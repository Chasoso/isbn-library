import { config } from "../config";
import type {
  Book,
  BookLookupResult,
  CategoryDefinition,
  ColophonAiResult,
  CreateBookPayload,
  CreateCategoryPayload,
  UpdateCategoryPayload,
} from "../types";
import { mockSession } from "./mockData";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const request = async <T>(
  path: string,
  accessToken: string,
  init?: RequestInit,
): Promise<T> => {
  const response = await fetch(`${config.apiBaseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const payload = (await response.json().catch(() => ({}))) as { message?: string };

  if (!response.ok) {
    throw new ApiError(payload.message ?? "API request failed", response.status);
  }

  return payload as T;
};

const ensureMockBook = (isbn: string): Book => {
  try {
    return mockSession.getBook(isbn);
  } catch {
    throw new ApiError("Book not found", 404);
  }
};

export const getBooks = async (
  accessToken: string,
  filters?: {
    query?: string;
    bookFormat?: string;
    categoryId?: string;
    readingStatus?: string;
  },
): Promise<{ items: Book[] }> => {
  if (config.e2eDemoMode) {
    return mockSession.getBooks(filters);
  }

  const params = new URLSearchParams();

  if (filters?.query) {
    params.set("q", filters.query);
  }
  if (filters?.bookFormat) {
    params.set("bookFormat", filters.bookFormat);
  }
  if (filters?.categoryId) {
    params.set("categoryId", filters.categoryId);
  }
  if (filters?.readingStatus) {
    params.set("readingStatus", filters.readingStatus);
  }

  const search = params.toString();
  return request<{ items: Book[] }>(`/books${search ? `?${search}` : ""}`, accessToken);
};

export const getBook = async (accessToken: string, isbn: string): Promise<Book> => {
  if (config.e2eDemoMode) {
    return ensureMockBook(isbn);
  }

  return request<Book>(`/books/${isbn}`, accessToken);
};

export const createBook = async (
  accessToken: string,
  payload: CreateBookPayload,
): Promise<Book> => {
  if (config.e2eDemoMode) {
    try {
      return mockSession.createBook(payload);
    } catch {
      throw new ApiError("Book already exists", 409);
    }
  }

  return request<Book>("/books", accessToken, {
    method: "POST",
    body: JSON.stringify(payload),
  });
};

export const deleteBook = async (accessToken: string, isbn: string): Promise<void> => {
  if (config.e2eDemoMode) {
    mockSession.deleteBook(isbn);
    return;
  }

  return request<void>(`/books/${isbn}`, accessToken, {
    method: "DELETE",
  });
};

export const lookupBook = async (
  accessToken: string,
  isbn: string,
): Promise<BookLookupResult> => {
  if (config.e2eDemoMode) {
    try {
      return mockSession.lookupBook(isbn);
    } catch {
      throw new ApiError("Book metadata not found", 404);
    }
  }

  return request<BookLookupResult>(`/lookup/${isbn}`, accessToken);
};

const MAX_COLOPHON_IMAGE_BYTES = 6 * 1024 * 1024;

const fileToBase64 = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 32 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
};

const demoColophonAiResult = (file: File): ColophonAiResult => {
  if (file.name === "ai-failure.png") {
    throw new ApiError("AI recognition failed", 503);
  }

  if (file.name === "ai-ambiguous.png") {
    return {
      titleCandidates: ["候補タイトルA", "候補タイトルB"],
      authorCandidates: ["著者候補A", "著者候補B"],
      publisherCandidates: [],
      isbnCandidates: [],
      publishedDateCandidates: [],
      publishedDate: "",
    };
  }

  return {
    titleCandidates: ["AI候補タイトルA", "AI候補タイトルB"],
    authorCandidates: ["AI候補著者"],
    publisherCandidates: ["AI候補出版社"],
    isbnCandidates: ["9780000000000"],
    publishedDateCandidates: [
      { date: "2014年9月19日", edition: "first" },
      { date: "2025年1月15日", edition: "reprint" },
    ],
    publishedDate: "2014年9月19日",
  };
};

export const recognizeColophonWithAi = async (
  accessToken: string,
  image: File,
): Promise<ColophonAiResult> => {
  if (config.e2eDemoMode) {
    return demoColophonAiResult(image);
  }

  if (image.size > MAX_COLOPHON_IMAGE_BYTES) {
    throw new ApiError("Image exceeds the 6 MB limit", 413);
  }
  if (image.type !== "image/jpeg" && image.type !== "image/png") {
    throw new ApiError("Use a JPEG or PNG image", 415);
  }

  return request<ColophonAiResult>("/colophon/recognize", accessToken, {
    method: "POST",
    body: JSON.stringify({
      mimeType: image.type,
      imageBase64: await fileToBase64(image),
    }),
  });
};

export const updateBookStatus = async (
  accessToken: string,
  isbn: string,
  readingStatus: string,
): Promise<Book> => {
  if (config.e2eDemoMode) {
    return mockSession.updateBookStatus(isbn, readingStatus);
  }

  return request<Book>(`/books/${isbn}/status`, accessToken, {
    method: "PATCH",
    body: JSON.stringify({ readingStatus }),
  });
};

export const getCategories = async (
  accessToken: string,
): Promise<{ items: CategoryDefinition[] }> => {
  if (config.e2eDemoMode) {
    return mockSession.getCategories();
  }

  return request<{ items: CategoryDefinition[] }>("/categories", accessToken);
};

export const createCategory = async (
  accessToken: string,
  payload: CreateCategoryPayload,
): Promise<CategoryDefinition> => {
  if (config.e2eDemoMode) {
    return mockSession.createCategory(payload);
  }

  return request<CategoryDefinition>("/categories", accessToken, {
    method: "POST",
    body: JSON.stringify(payload),
  });
};

export const updateCategory = async (
  accessToken: string,
  categoryId: string,
  payload: UpdateCategoryPayload,
): Promise<CategoryDefinition> => {
  if (config.e2eDemoMode) {
    return mockSession.updateCategory(categoryId, payload);
  }

  return request<CategoryDefinition>(`/categories/${categoryId}`, accessToken, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
};
