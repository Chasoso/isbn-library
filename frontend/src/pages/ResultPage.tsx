import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { defaultCategoryId, bookFormats, type BookFormat } from "../catalog";
import { AppLayout } from "../app-shell";
import {
  ApiError,
  createBook,
  getBook,
  getCategories,
  lookupBook,
  recognizeColophonWithAi,
} from "../lib/api";
import { readingStatuses, type ReadingStatus } from "../readingStatus";
import type { Book, BookLookupResult, CategoryDefinition, ColophonAiResult } from "../types";
import { CoverArt } from "../view-helpers";
import { prepareColophonImage, recognizeColophon, type ColophonOcrCandidate } from "../lib/colophonOcr";

const defaultBookFormat: BookFormat = bookFormats[bookFormats.length - 1];
const defaultReadingStatus: ReadingStatus = readingStatuses[0];

interface ManualMetadataValue {
  value: string;
  source: "manual" | "ocr" | "ai";
}

const emptyManualMetadataValue = (): ManualMetadataValue => ({ value: "", source: "manual" });

function applyGeneratedMetadataValue(
  current: ManualMetadataValue,
  candidate: string,
  source: "ocr" | "ai",
): ManualMetadataValue {
  if (!candidate.trim()) {
    return current.source === "manual" ? current : emptyManualMetadataValue();
  }

  if (current.value.trim() && current.source === "manual") return current;
  return { value: candidate, source };
}

function clearGeneratedMetadataValue(current: ManualMetadataValue): ManualMetadataValue {
  return current.source === "manual" ? current : emptyManualMetadataValue();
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
  const [aiResult, setAiResult] = useState<ColophonAiResult | null>(null);
  const [selectedAiTitle, setSelectedAiTitle] = useState("");
  const [selectedAiAuthor, setSelectedAiAuthor] = useState("");
  const [selectedAiPublisher, setSelectedAiPublisher] = useState("");
  const [selectedAiPublishedDate, setSelectedAiPublishedDate] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const photoBusy = ocrBusy || aiBusy;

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
    setManualAuthor(clearGeneratedMetadataValue);
    setManualPublisher(clearGeneratedMetadataValue);
    setManualPublishedDate(clearGeneratedMetadataValue);
    setOcrError(null);
    setOcrProgress(0);
    setOcrStatus("");
    setAiResult(null);
    setSelectedAiTitle("");
    setSelectedAiAuthor("");
    setSelectedAiPublisher("");
    setSelectedAiPublishedDate("");
    setAiError(null);
  };

  const handleRecognize = async (): Promise<void> => {
    if (!colophonPhoto || photoBusy) return;

    setOcrBusy(true);
    setOcrCandidates([]);
    setSelectedOcrCandidateIds([]);
    setOcrError(null);
    setAiResult(null);
    setAiError(null);

    try {
      const reportProgress = (status: string, progress: number): void => {
        setOcrStatus(status);
        setOcrProgress(Math.max(0, Math.min(100, Math.round(progress * 100))));
      };
      const preparedPhoto = await prepareColophonImage(colophonPhoto, reportProgress);
      if (preparedPhoto !== colophonPhoto) setColophonPhoto(preparedPhoto);
      const result = await recognizeColophon(preparedPhoto, reportProgress);
      setManualAuthor((current) => applyGeneratedMetadataValue(current, result.metadata.author, "ocr"));
      setManualPublisher((current) => applyGeneratedMetadataValue(current, result.metadata.publisher, "ocr"));
      setManualPublishedDate((current) => applyGeneratedMetadataValue(current, result.metadata.publishedDate, "ocr"));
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

  const handleAiRecognize = async (): Promise<void> => {
    if (!colophonPhoto || photoBusy) return;

    setAiBusy(true);
    setAiResult(null);
    setSelectedAiTitle("");
    setSelectedAiAuthor("");
    setSelectedAiPublisher("");
    setSelectedAiPublishedDate("");
    setAiError(null);
    setOcrCandidates([]);
    setSelectedOcrCandidateIds([]);
    setOcrError(null);

    try {
      const preparedPhoto = await prepareColophonImage(colophonPhoto, () => undefined);
      if (preparedPhoto !== colophonPhoto) setColophonPhoto(preparedPhoto);
      const result = await recognizeColophonWithAi(accessToken, preparedPhoto);
      const singleCandidate = (candidates: string[]): string => candidates.length === 1 ? candidates[0] : "";

      setManualAuthor((current) => applyGeneratedMetadataValue(current, singleCandidate(result.authorCandidates), "ai"));
      setManualPublisher((current) => applyGeneratedMetadataValue(current, singleCandidate(result.publisherCandidates), "ai"));
      setManualPublishedDate((current) => applyGeneratedMetadataValue(current, result.publishedDate, "ai"));
      setAiResult(result);
      if (
        result.titleCandidates.length === 0 &&
        result.authorCandidates.length === 0 &&
        result.publisherCandidates.length === 0 &&
        result.isbnCandidates.length === 0 &&
        result.publishedDateCandidates.length === 0
      ) {
        setAiError("候補を読み取れませんでした。写真を変えるか、手入力してください。");
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 413) {
        setAiError("写真は6 MB以下にしてください。写真を変えるか、手入力してください。");
      } else if (error instanceof ApiError && error.status === 415) {
        setAiError("JPEGまたはPNGの写真を選んでください。HEIC/HEIFは端末内で変換します。");
      } else {
        setAiError("AI読み取りに失敗しました。写真を変えるか、手入力してください。");
      }
    } finally {
      setAiBusy(false);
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

  const applySelectedAiTitle = (): void => {
    if (!selectedAiTitle) return;
    setManualTitle(selectedAiTitle);
    setTitleError(null);
  };

  const applySelectedAiMetadata = (field: "author" | "publisher" | "publishedDate", value: string): void => {
    if (!value) return;
    if (field === "author") setManualAuthor({ value, source: "manual" });
    if (field === "publisher") setManualPublisher({ value, source: "manual" });
    if (field === "publishedDate") setManualPublishedDate({ value, source: "manual" });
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
                disabled={photoBusy}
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
                disabled={photoBusy}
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
              className="ghost-button"
              data-testid="colophon-ocr-button"
              onClick={() => void handleRecognize()}
              disabled={!colophonPhoto || photoBusy}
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
            <p className="subtle ai-disclosure">
              AI読み取りでは写真をAWS Bedrockへ送信します。写真や候補応答はこのアプリに保存しません。AWS側の保持条件はモデルと設定によります。
            </p>
            <button
              type="button"
              className="primary-button"
              data-testid="colophon-ai-button"
              onClick={() => void handleAiRecognize()}
              disabled={!colophonPhoto || photoBusy}
            >
              {aiBusy ? "AIで読み取り中..." : "AIで候補を読み取る"}
            </button>
            {aiBusy ? <p className="ocr-progress" role="status" aria-live="polite">AIで奥付を読み取っています...</p> : null}
            {aiError ? <p className="field-error" role="alert" data-testid="colophon-ai-error">{aiError}</p> : null}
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
            {aiResult ? (
              <div className="ai-candidates" data-testid="colophon-ai-candidates">
                {aiResult.titleCandidates.length > 0 ? (
                  <fieldset className="ocr-candidates">
                    <legend>AIタイトル候補</legend>
                    {aiResult.titleCandidates.map((candidate) => (
                      <label key={candidate}>
                        <input
                          type="radio"
                          name="ai-title-candidate"
                          value={candidate}
                          checked={selectedAiTitle === candidate}
                          onChange={() => setSelectedAiTitle(candidate)}
                        />
                        <span>{candidate}</span>
                      </label>
                    ))}
                    <button
                      type="button"
                      className="ghost-button"
                      data-testid="apply-ai-title-button"
                      disabled={!selectedAiTitle}
                      onClick={applySelectedAiTitle}
                    >
                      タイトルに反映
                    </button>
                  </fieldset>
                ) : null}
                {aiResult.authorCandidates.length > 1 ? (
                  <div className="ai-field-candidate">
                    <label>
                      <span>著者候補</span>
                      <select value={selectedAiAuthor} onChange={(event) => setSelectedAiAuthor(event.target.value)}>
                        <option value="">候補を選択</option>
                        {aiResult.authorCandidates.map((candidate) => <option key={candidate}>{candidate}</option>)}
                      </select>
                    </label>
                    <button type="button" className="ghost-button" disabled={!selectedAiAuthor} onClick={() => applySelectedAiMetadata("author", selectedAiAuthor)}>
                      著者に反映
                    </button>
                  </div>
                ) : null}
                {aiResult.publisherCandidates.length > 1 ? (
                  <div className="ai-field-candidate">
                    <label>
                      <span>出版社候補</span>
                      <select value={selectedAiPublisher} onChange={(event) => setSelectedAiPublisher(event.target.value)}>
                        <option value="">候補を選択</option>
                        {aiResult.publisherCandidates.map((candidate) => <option key={candidate}>{candidate}</option>)}
                      </select>
                    </label>
                    <button type="button" className="ghost-button" disabled={!selectedAiPublisher} onClick={() => applySelectedAiMetadata("publisher", selectedAiPublisher)}>
                      出版社に反映
                    </button>
                  </div>
                ) : null}
                {aiResult.publishedDateCandidates.length > 0 &&
                (aiResult.publishedDateCandidates.length > 1 || !aiResult.publishedDate) ? (
                  <div className="ai-field-candidate">
                    <label>
                      <span>出版日候補（初版を優先）</span>
                      <select value={selectedAiPublishedDate} onChange={(event) => setSelectedAiPublishedDate(event.target.value)}>
                        <option value="">候補を選択</option>
                        {aiResult.publishedDateCandidates.map((candidate, index) => (
                          <option key={`${candidate.date}-${candidate.edition}-${index}`} value={candidate.date}>
                            {candidate.date}（{candidate.edition === "first" ? "初版" : candidate.edition === "reprint" ? "重版" : "不明"}）
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="button" className="ghost-button" disabled={!selectedAiPublishedDate} onClick={() => applySelectedAiMetadata("publishedDate", selectedAiPublishedDate)}>
                      出版日に反映
                    </button>
                  </div>
                ) : null}
                {aiResult.isbnCandidates.length > 0 ? (
                  <p className="subtle ai-isbn-candidates">
                    奥付のISBN候補: {aiResult.isbnCandidates.join("、")}（登録には読み取ったISBN {isbn} を使います）
                  </p>
                ) : null}
              </div>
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
            disabled={categories.length === 0 || photoBusy}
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
