import { config } from "../config";

export interface ColophonOcrCandidate {
  id: string;
  text: string;
  titleText: string;
}

export interface ColophonMetadataCandidates {
  author: string;
  publisher: string;
  publishedDate: string;
}

export interface ColophonOcrResult {
  candidates: ColophonOcrCandidate[];
  metadata: ColophonMetadataCandidates;
}

const demoOcrCallCounts = new Map<string, number>();

type ColophonField = keyof ColophonMetadataCandidates;

const metadataLabels: Record<ColophonField, RegExp> = {
  author: /^(?:著者|編著者|編者|訳者|翻訳者|監修者|監修|著|編|訳)\s*[:：\s]+(.+)$/u,
  publisher: /^(?:発行所|発行者|出版社|発行元|発売元)\s*[:：\s]+(.+)$/u,
  publishedDate: /^(?:発行年月日|初版発行日|初版発行|発行日|発売日)\s*[:：\s]+(.+)$/u,
};

const titleLabel = /^(?:書名|書籍名|題名|タイトル)\s*[:：\s]+(.+)$/u;
const heifFileExtension = /\.(?:heic|heif|hif)$/iu;
const heifBrands = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "heif"]);

const cleanLine = (line: string): string => line.replace(/\s+/gu, " ").trim();

function extractMetadata(lines: string[]): ColophonMetadataCandidates {
  const metadata: ColophonMetadataCandidates = { author: "", publisher: "", publishedDate: "" };

  for (const line of lines) {
    for (const field of Object.keys(metadataLabels) as ColophonField[]) {
      if (metadata[field]) continue;
      const match = line.match(metadataLabels[field]);
      if (match?.[1]) metadata[field] = cleanLine(match[1]);
    }
  }

  return metadata;
}

export function parseColophonText(text: string): ColophonOcrResult {
  const lines = [...new Set(text.split(/\r?\n/u).map(cleanLine).filter(Boolean))];

  return {
    candidates: lines.map((line, index) => ({
      id: `line-${index + 1}`,
      text: line,
      titleText: cleanLine(line.match(titleLabel)?.[1] ?? line),
    })),
    metadata: extractMetadata(lines),
  };
}

async function isHeifImage(file: File): Promise<boolean> {
  const mimeType = file.type.toLowerCase();
  if (mimeType.includes("heic") || mimeType.includes("heif") || heifFileExtension.test(file.name)) {
    return true;
  }

  const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  if (new TextDecoder().decode(header.slice(4, 8)) !== "ftyp") return false;

  for (let offset = 8; offset + 4 <= header.length; offset += 4) {
    const brand = new TextDecoder().decode(header.slice(offset, offset + 4));
    if (heifBrands.has(brand)) return true;
  }

  return false;
}

export async function prepareColophonImage(
  image: File,
  onProgress: (status: string, progress: number) => void,
): Promise<File> {
  if (!await isHeifImage(image)) return image;

  onProgress("HEIC/HEIF写真を変換中", 0.05);
  const outputName = `${image.name.replace(heifFileExtension, "") || "colophon"}.jpg`;
  if (config.e2eDemoMode) {
    return new File([image], outputName, { type: "image/jpeg", lastModified: image.lastModified });
  }

  const { default: convertHeif } = await import("heic2any");
  const converted = await convertHeif({ blob: image, toType: "image/jpeg", quality: 0.92 });
  const jpeg = Array.isArray(converted) ? converted[0] : converted;
  if (!jpeg || jpeg.size === 0) throw new Error("HEIC/HEIF conversion returned an empty image.");

  return new File([jpeg], outputName, { type: "image/jpeg", lastModified: image.lastModified });
}

export async function recognizeColophon(
  image: File,
  onProgress: (status: string, progress: number) => void,
): Promise<ColophonOcrResult> {
  if (config.e2eDemoMode) {
    onProgress("OCR候補を準備中", 0.5);
    if (image.name === "unreadable.png") return parseColophonText("");
    if (image.name === "colophon-photo-a.png") {
      return parseColophonText(
        "書名: 写真Aタイトル\n著者: 写真A著者\n発行所: 写真A出版社\n発行日: 2024年1月2日",
      );
    }
    if (image.name === "colophon-photo-b.png") {
      const callCount = demoOcrCallCounts.get(image.name) ?? 0;
      demoOcrCallCounts.set(image.name, callCount + 1);
      if (callCount === 0) {
        return parseColophonText("書名: 写真Bタイトル\n著者: OCR著者B\n発行所: OCR出版社B");
      }
      if (callCount === 1) {
        return parseColophonText("書名: 写真Bタイトル\n発行所: OCR出版社B2");
      }
      return parseColophonText("書名: 写真Bタイトルのみ");
    }
    return parseColophonText(
      "書名: OCR候補タイトル\n著者: OCR著者\n発行所: OCR出版社\n発行日: 2025年1月10日",
    );
  }

  const { createWorker, OEM } = await import("tesseract.js");
  onProgress("日本語OCRを準備中", 0);

  const worker = await createWorker("jpn", OEM.LSTM_ONLY, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr",
    langPath: "/ocr",
    gzip: true,
    logger: ({ status, progress }) => onProgress(status, progress),
  });

  try {
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
    const lineText = data.blocks?.flatMap((block) => block.paragraphs.flatMap((paragraph) =>
      paragraph.lines.map((line) => line.text),
    )).join("\n");
    return parseColophonText(lineText?.trim() ? lineText : data.text);
  } finally {
    await worker.terminate();
  }
}
