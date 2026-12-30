import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { defaultCategoryId, bookFormats, type BookFormat } from "../catalog";
import { AppLayout } from "../app-shell";
import { ApiError, createBook, getBook, getCategories, lookupBook } from "../lib/api";
import { readingStatuses, type ReadingStatus } from "../readingStatus";
import type { Book, BookLookupResult, CategoryDefinition } from "../types";
import { CoverArt } from "../view-helpers";
import { prepareColophonImage, recognizeColophon, type ColophonOcrCandidate } from "../lib/colophonOcr";

const defaultBookFormat: BookFormat = bookFormats[bookFormats.length - 1];
const defaultReadingStatus: ReadingStatus = readingStatuses[0];

interface ManualMetadataValue {
  value: string;
  source: "manual" | "ocr";
}

const emptyManualMetadataValue = (): ManualMetadataValue => ({ value: "", source: "manual" });

function applyOcrMetadataValue(current: ManualMetadataValue, candidate: string): ManualMetadataValue {
  if (!candidate.trim()) {
    return current.source === "ocr" ? emptyManualMetadataValue() : current;
  }

  if (current.value.trim() && current.source !== "ocr") return current;
  return { value: candidate, source: "ocr" };
}

function clearOcrMetadataValue(current: ManualMetadataValue): ManualMetadataValue {
  return current.source === "ocr" ? emptyManualMetadataValue() : current;
}

export function ResultPage({ accessToken }: { accessToken: string }) {
  const { isbn = "" } = useParams();
  const navigate = useNavigate();
  const [book, setBook] = useState<BookLookupResult | Book | null>(null);
  const [registered, setRegistered] = useState(false);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryDefinition[]>([]);
  const [bookFormat, setBookFormat] = useState<BookFormat>(defaultBookFormat);
  const [categoryId, setCategoryId] = useState(defaultCategoryId);
  const [readingStatus, setReadingStatus] = useState<ReadingStatus>(defaultReadingStatus);
  const [manualTitle, setManualTitle] = useState("");
  const [manualAuthor, setManualAuthor] = useState<ManualMetadataValue>(emptyManualMetadataValue);
  const [manualPublisher, setManualPublisher] = useState<ManualMetadataValue>(emptyManualMetadataValue);
  const [manualPublishedDate, setManualPublishedDate] = useState<ManualMetadataValue>(emptyManualMetadataValue);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [colophonPhoto, setColophonPhoto] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [ocrCandidates, setOcrCandidates] = useState<ColophonOcrCandidate[]>([]);
  const [selectedOcrCandidateIds, setSelectedOcrCandidateIds] = useState<string[]>([]);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrStatus, setOcrStatus] = useState("");
  const [ocrError, setOcrError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!colophonPhoto) {
      setPhotoPreviewUrl(null);
      return;
    }

    const previewUrl = URL.createObjectURL(colophonPhoto);
    setPhotoPreviewUrl(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [colophonPhoto]);

  useEffect(() => {
    const loadCategories = async (): Promise<void> => {
      try {
        const result = await getCategories(accessToken);
        setCategories(result.items);
        if (result.items.length > 0) {
          setCategoryId(result.items[0].categoryId);
        }
      } catch {
        setCategories([]);
      }
    };

    void loadCategories();
  }, [accessToken]);

  useEffect(() => {
    const load = async (): Promise<void> => {
      setLoading(true);
      setLookupFailed(false);
      setMessage(null);

      try {
        const existing = await getBook(accessToken, isbn);
        setRegistered(true);
        setBook(existing);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) {
          setMessage("書籍情報の読み込みに失敗しました。");
          setLoading(false);
          return;
        }

        setRegistered(false);

        try {
          const lookedUp = await lookupBook(accessToken, isbn);
          setBook(lookedUp);
        } catch (lookupError) {
          if (lookupError instanceof ApiError && lookupError.status === 404) {
            setLookupFailed(true);
            setBook(null);
          } else if (lookupError instanceof ApiError && lookupError.status === 503) {
            setMessage("書誌情報の取得が混み合っています。少し待ってから再試行してください。");
          } else {
            setMessage("書誌情報の取得に失敗しました。");
          }
        }
      } finally {
        setLoading(false);
      }
    };

    void load();
  }, [accessToken, isbn]);

  const handleCreate = async (): Promise<void> => {
    if (registered || (!book && !lookupFailed)) return;

    const title = book?.title ?? manualTitle.trim();
    if (!title) {
      setTitleError("タイトルを入力してください。");
      return;
    }

    setTitleError(null);

    try {
      await createBook(accessToken, {
        isbn,
        title,
        author: book?.author ?? manualAuthor.value.trim(),
        publisher: book?.publisher ?? manualPublisher.value.trim(),
        publishedDate: book?.publishedDate ?? manualPublishedDate.value.trim(),
        coverImageUrl: book?.coverImageUrl ?? "",
        bookFormat,
        categoryId,
        readingStatus,
      });
      navigate(`/books/${isbn}`, { replace: true });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setRegistered(true);
        setMessage("この本はすでに登録されています。");
      } else {
        setMessage("書籍の登録に失敗しました。");
      }
    }
  };

  const handlePhotoChange = (file: File | undefined): void => {
    setColophonPhoto(file ?? null);
    setOcrCandidates([]);
    setSelectedOcrCandidateIds([]);
    setManualAuthor(clearOcrMetadataValue);
    setManualPublisher(clearOcrMetadataValue);
    setManualPublishedDate(clearOcrMetadataValue);
    setOcrError(null);
    setOcrProgress(0);
    setOcrStatus("");
  };

  const handleRecognize = async (): Promise<void> => {
    if (!colophonPhoto || ocrBusy) return;

    setOcrBusy(true);
    setOcrCandidates([]);
    setSelectedOcrCandidateIds([]);
    setOcrError(null);

    try {
      const reportProgress = (status: string, progress: number): void => {
        setOcrStatus(status);
        setOcrProgress(Math.max(0, Math.min(100, Math.round(progress * 100))));
      };
      const preparedPhoto = await prepareColophonImage(colophonPhoto, reportProgress);
      if (preparedPhoto !== colophonPhoto) setColophonPhoto(preparedPhoto);
      const result = await recognizeColophon(preparedPhoto, reportProgress);
      setManualAuthor((current) => applyOcrMetadataValue(current, result.metadata.author));
      setManualPublisher((current) => applyOcrMetadataValue(current, result.metadata.publisher));
      setManualPublishedDate((current) => applyOcrMetadataValue(current, result.metadata.publishedDate));
      if (result.candidates.length === 0) {
        setOcrError("読み取れませんでした。写真を変えるか、手入力してください。");
        return;
      }

      setOcrCandidates(result.candidates);
    } catch {
      setOcrError("読み取りに失敗しました。写真を変えるか、手入力してください。");
    } finally {
      setOcrBusy(false);
      setOcrStatus("");
    }
  };

  const applySelectedTitleCandidates = (): void => {
    const selected = ocrCandidates
      .filter((candidate) => selectedOcrCandidateIds.includes(candidate.id))
      .map((candidate) => candidate.titleText);
    if (selected.length > 0) {
      const title = selected.join(" ");
      setManualTitle(title);
      if (title.trim()) setTitleError(null);
    }
  };

  return (
    <AppLayout title="スキャン結果" subtitle={`ISBN ${isbn}`}>
      {!lookupFailed ? (
      <section className={`panel result-banner ${registered ? "is-registered" : "is-unregistered"}`}>
        <p className="section-label">SCAN RESULT</p>
        <h2>
          {loading ? "判定中..." : registered ? "この本はすでに登録されています" : "この本は未登録です"}
        </h2>
        {message ? <p className="subtle">{message}</p> : null}
      </section>
      ) : null}

      {!loading && lookupFailed && !registered ? (
        <section className="panel manual-registration-form" aria-labelledby="manual-registration-title">
          <p className="section-label">手動登録</p>
          <h3 id="manual-registration-title">書誌情報が見つかりませんでした</h3>
          <p className="subtle">ISBN: <strong>{isbn}</strong></p>
          <section className="colophon-ocr" aria-labelledby="colophon-ocr-title">
            <div>
              <h4 id="colophon-ocr-title">奥付写真</h4>
            </div>
            <div className="photo-picker-row">
              <input
                ref={photoInputRef}
                data-testid="colophon-photo-input"
                className="photo-picker-input"
                type="file"
                accept="image/*,.heic,.heif,.hif"
                capture="environment"
                disabled={ocrBusy}
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  handlePhotoChange(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
              <button
                type="button"
                className="ghost-button"
                onClick={() => photoInputRef.current?.click()}
                disabled={ocrBusy}
              >
                {colophonPhoto ? "写真を変更" : "写真を撮る・選ぶ"}
              </button>
              {colophonPhoto ? <span className="photo-file-name">{colophonPhoto.name}</span> : null}
            </div>
            {photoPreviewUrl ? (
              <img className="colophon-photo-preview" src={photoPreviewUrl} alt="奥付写真プレビュー" />
            ) : null}
            <button
              type="button"
              className="primary-button"
              data-testid="colophon-ocr-button"
              onClick={() => void handleRecognize()}
              disabled={!colophonPhoto || ocrBusy}
            >
              {ocrBusy ? "読み取り中..." : "文字を読み取る"}
            </button>
            {ocrBusy ? (
              <div className="ocr-progress" role="status" aria-live="polite">
                <span>{ocrStatus || "日本語OCRを準備中"}</span>
                <progress max="100" value={ocrProgress} />
              </div>
            ) : null}
            {ocrError ? <p className="field-error" role="alert" data-testid="colophon-ocr-error">{ocrError}</p> : null}
            {ocrCandidates.length > 0 ? (
              <fieldset className="ocr-candidates">
                <legend>タイトル候補</legend>
                {ocrCandidates.map((candidate) => (
                  <label key={candidate.id}>
                    <input
                      type="checkbox"
                      checked={selectedOcrCandidateIds.includes(candidate.id)}
                      onChange={(event) => {
                        setSelectedOcrCandidateIds((selected) => event.target.checked
                          ? [...selected, candidate.id]
                          : selected.filter((id) => id !== candidate.id));
                      }}
                    />
                    <span>{candidate.text}</span>
                  </label>
                ))}
                <button
                  type="button"
                  className="ghost-button"
                  data-testid="apply-ocr-title-button"
                  disabled={selectedOcrCandidateIds.length === 0}
                  onClick={applySelectedTitleCandidates}
                >
                  タイトルに反映
                </button>
              </fieldset>
            ) : null}
          </section>
          <div className="manual-fields">
            <label>
              <span>タイトル *</span>
              <input
                name="title"
                value={manualTitle}
                onChange={(event) => {
                  setManualTitle(event.target.value);
                  if (event.target.value.trim()) setTitleError(null);
                }}
                aria-invalid={Boolean(titleError)}
                aria-describedby={titleError ? "manual-title-error" : undefined}
                required
              />
              {titleError ? (
                <span id="manual-title-error" className="field-error" role="alert">
                  {titleError}
                </span>
              ) : null}
            </label>
            <label>
              <span>著者</span>
              <input
                name="author"
                value={manualAuthor.value}
                onChange={(event) => setManualAuthor({ value: event.target.value, source: "manual" })}
              />
            </label>
            <label>
              <span>出版社</span>
              <input
                name="publisher"
                value={manualPublisher.value}
                onChange={(event) => setManualPublisher({ value: event.target.value, source: "manual" })}
              />
            </label>
            <label>
              <span>出版日</span>
              <input
                name="publishedDate"
                value={manualPublishedDate.value}
                onChange={(event) => setManualPublishedDate({ value: event.target.value, source: "manual" })}
              />
            </label>
          </div>
          <div className="classification-grid">
            <label>
              <span>書籍形式</span>
              <select value={bookFormat} onChange={(event) => setBookFormat(event.target.value as BookFormat)}>
                {bookFormats.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>カテゴリ</span>
              <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                {categories.map((item) => (
                  <option key={item.categoryId} value={item.categoryId}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>読書状態</span>
              <select value={readingStatus} onChange={(event) => setReadingStatus(event.target.value as ReadingStatus)}>
                {readingStatuses.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            className="primary-button"
            data-testid="manual-register-button"
            onClick={() => void handleCreate()}
            disabled={categories.length === 0}
          >
            この内容で登録する
          </button>
        </section>
      ) : null}

      {!lookupFailed ? (
      <section className="panel detail-panel">
        <div className="section-heading">
          <div>
            <p className="section-label">書誌情報</p>
            <h3>登録前に内容を確認します</h3>
          </div>
          {!registered ? (
            <Link className="text-link" to="/categories">
              カテゴリ管理
            </Link>
          ) : null}
        </div>
        {loading ? <p className="empty-copy">書誌情報を取得しています...</p> : null}
        {!loading && lookupFailed ? (
          <p className="empty-copy">外部サービスから書誌情報を取得できませんでした。</p>
        ) : null}
        {!loading && book ? (
          <>
            <div className="detail-grid">
              <CoverArt book={book} large className="detail-cover" />
              <div className="detail-copy">
                <h2>{book.title || "無題"}</h2>
                <dl className="detail-meta-list">
                  <div>
                    <dt>著者</dt>
                    <dd>{book.author || "-"}</dd>
                  </div>
                  <div>
                    <dt>出版社</dt>
                    <dd>{book.publisher || "-"}</dd>
                  </div>
                  <div>
                    <dt>発売日</dt>
                    <dd>{book.publishedDate || "-"}</dd>
                  </div>
                  <div>
                    <dt>形態</dt>
                    <dd>{"bookFormat" in book ? book.bookFormat : bookFormat}</dd>
                  </div>
                  <div>
                    <dt>カテゴリ</dt>
                    <dd>
                      {"categoryName" in book
                        ? book.categoryName
                        : categories.find((item) => item.categoryId === categoryId)?.name ?? "未設定"}
                    </dd>
                  </div>
                  <div>
                    <dt>読書ステータス</dt>
                    <dd>{"readingStatus" in book ? book.readingStatus : readingStatus}</dd>
                  </div>
                </dl>
              </div>
            </div>
            {!registered ? (
              <>
                <div className="classification-grid">
                  <label>
                    <span>形態</span>
                    <select
                      value={bookFormat}
                      onChange={(event) => setBookFormat(event.target.value as BookFormat)}
                    >
                      {bookFormats.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>カテゴリ</span>
                    <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                      {categories.map((item) => (
                        <option key={item.categoryId} value={item.categoryId}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                    {categories.length === 0 ? (
                      <small>先にカテゴリ管理でカテゴリを追加してください。</small>
                    ) : null}
                  </label>
                  <label>
                    <span>読書ステータス</span>
                    <select
                      value={readingStatus}
                      onChange={(event) => setReadingStatus(event.target.value as ReadingStatus)}
                    >
                      {readingStatuses.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button className="primary-button" onClick={() => void handleCreate()} disabled={categories.length === 0}>
                  蔵書に登録する
                </button>
              </>
            ) : null}
          </>
        ) : null}
      </section>
      ) : null}
    </AppLayout>
  );
}
