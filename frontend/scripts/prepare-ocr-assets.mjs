import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(frontendRoot, "public", "ocr");
const dependenciesDirectory = path.join(frontendRoot, "node_modules");

const assets = [
  ["tesseract.js", "dist", "worker.min.js"],
  ["tesseract.js-core", "tesseract-core-lstm.wasm.js"],
  ["tesseract.js-core", "tesseract-core-lstm.wasm"],
  ["tesseract.js-core", "tesseract-core-simd-lstm.wasm.js"],
  ["tesseract.js-core", "tesseract-core-simd-lstm.wasm"],
  ["tesseract.js-core", "tesseract-core-relaxedsimd-lstm.wasm.js"],
  ["tesseract.js-core", "tesseract-core-relaxedsimd-lstm.wasm"],
  ["@tesseract.js-data", "jpn", "4.0.0_best_int", "jpn.traineddata.gz"],
];

await mkdir(outputDirectory, { recursive: true });
await Promise.all(
  assets.map(async (asset) => {
    const source = path.join(dependenciesDirectory, ...asset);
    const destination = path.join(outputDirectory, path.basename(source));
    await copyFile(source, destination);
  }),
);
