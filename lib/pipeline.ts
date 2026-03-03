/**
 * OpenCV.js processing pipeline.
 * Each mode produces a different quality/aggressiveness level.
 *
 * Mode A "bw"    – Aggressive binarization: white background, pure black text.
 * Mode B "gray"  – Gentle enhancement: clean greyscale, preserves soft strokes.
 * Mode C "color" – Illumination correction + color preservation.
 *
 * This module is imported ONLY inside the Web Worker (no DOM APIs).
 */

import type { ProcessingConfig, ProcessingMode } from "./types";

// cv is the global OpenCV object injected by opencv.js
declare const cv: any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Apply background normalization by estimating the illumination using a large morphological dilation
 * and then dividing/subtracting the image by the estimated background.
 * This removes shadows and uneven lighting.
 */
function normalizeBackground(src: any, bgKernelSize: number): any {
    const gray = new cv.Mat();
    // Convert to greyscale for background estimation
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

    // Estimate background with large dilation (a big kernel picks up only bright areas)
    const kSize = bgKernelSize % 2 === 0 ? bgKernelSize + 1 : bgKernelSize;
    const kernel = cv.getStructuringElement(
        cv.MORPH_ELLIPSE,
        new cv.Size(kSize, kSize)
    );
    const bg = new cv.Mat();
    cv.dilate(gray, bg, kernel);

    // Blur the background estimate to smooth it
    const bgBlur = new cv.Mat();
    const blurSize = Math.max(kSize, 51);
    const blurOdd = blurSize % 2 === 0 ? blurSize + 1 : blurSize;
    cv.GaussianBlur(bg, bgBlur, new cv.Size(blurOdd, blurOdd), 0);

    // Normalize: result = (gray * 255) / bgBlur → bright areas brought to 255
    const norm = new cv.Mat();
    cv.divide(gray, bgBlur, norm, 255.0);

    kernel.delete();
    bg.delete();
    bgBlur.delete();
    gray.delete();

    return norm; // single-channel, float-normalized uint8
}

/** Mode A: Black & White – Adaptive Gaussian Threshold */
function processBW(src: any, config: ProcessingConfig): any {
    const norm = normalizeBackground(src, config.bgKernelSize);

    // Adaptive threshold (Gaussian weighted mean)
    const bin = new cv.Mat();
    const blockSize = config.blockSize % 2 === 0 ? config.blockSize + 1 : config.blockSize;
    cv.adaptiveThreshold(
        norm,
        bin,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY,
        blockSize,
        config.C
    );

    // Morphological close to fill micro-gaps in letters while removing salt noise
    if (config.morphKernelSize > 1) {
        const morphKernel = cv.getStructuringElement(
            cv.MORPH_RECT,
            new cv.Size(config.morphKernelSize, config.morphKernelSize)
        );
        cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, morphKernel);
        // Small open to remove isolated noise pixels (very small kernel to protect thin strokes)
        const openKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, 1));
        cv.morphologyEx(bin, bin, cv.MORPH_OPEN, openKernel);
        morphKernel.delete();
        openKernel.delete();
    }

    // Convert single-channel back to RGBA for canvas
    const rgba = new cv.Mat();
    cv.cvtColor(bin, rgba, cv.COLOR_GRAY2RGBA);

    norm.delete();
    bin.delete();
    return rgba;
}

/** Mode B: Clean Greyscale – CLAHE + soft adaptive threshold */
function processGray(src: any, config: ProcessingConfig): any {
    const norm = normalizeBackground(src, config.bgKernelSize);

    // CLAHE (Contrast Limited Adaptive Histogram Equalization) for local contrast
    const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
    const enhanced = new cv.Mat();
    clahe.apply(norm, enhanced);
    clahe.delete();

    // Gentle adaptive threshold with larger block and smaller C → keeps soft tones
    const bin = new cv.Mat();
    const blockSize = config.blockSize % 2 === 0 ? config.blockSize + 1 : config.blockSize;
    cv.adaptiveThreshold(
        enhanced,
        bin,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY,
        blockSize,
        config.C
    );

    // Convert back to RGBA
    const rgba = new cv.Mat();
    cv.cvtColor(bin, rgba, cv.COLOR_GRAY2RGBA);

    norm.delete();
    enhanced.delete();
    bin.delete();
    return rgba;
}

/** Mode C: Color corrected – Background normalization per channel + CLAHE */
function processColor(src: any, config: ProcessingConfig): any {
    // Split channels
    const channels = new cv.MatVector();
    cv.split(src, channels);

    const resultChannels = new cv.MatVector();

    for (let i = 0; i < 3; i++) {
        const ch = channels.get(i);
        // Estimate background for this channel
        const kSize = config.bgKernelSize % 2 === 0 ? config.bgKernelSize + 1 : config.bgKernelSize;
        const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(kSize, kSize));
        const bg = new cv.Mat();
        cv.dilate(ch, bg, kernel);
        const bgBlur = new cv.Mat();
        const blurOdd = kSize % 2 === 0 ? kSize + 1 : kSize;
        cv.GaussianBlur(bg, bgBlur, new cv.Size(blurOdd, blurOdd), 0);
        // Normalize channel
        const norm = new cv.Mat();
        cv.divide(ch, bgBlur, norm, 255.0);
        // CLAHE on channel
        const clahe = new cv.CLAHE(1.5, new cv.Size(8, 8));
        const enhanced = new cv.Mat();
        clahe.apply(norm, enhanced);
        resultChannels.push_back(enhanced);
        clahe.delete();
        kernel.delete();
        bg.delete();
        bgBlur.delete();
        norm.delete();
        enhanced.delete();
        ch.delete();
    }

    // Alpha channel pass-through
    const alpha = channels.get(3);
    resultChannels.push_back(alpha);

    const result = new cv.Mat();
    cv.merge(resultChannels, result);

    channels.delete();
    resultChannels.delete();
    alpha.delete();

    return result;
}

/**
 * Main entry point. Takes an ImageData (from canvas), runs the pipeline
 * according to the mode, and returns processed ImageData.
 */
export function processImageData(
    imageData: ImageData,
    config: ProcessingConfig
): ImageData {
    // Load ImageData into an OpenCV Mat (RGBA)
    const src = cv.matFromImageData(imageData);

    let result: any;
    try {
        switch (config.mode as ProcessingMode) {
            case "bw":
                result = processBW(src, config);
                break;
            case "gray":
                result = processGray(src, config);
                break;
            case "color":
                result = processColor(src, config);
                break;
            default:
                result = processBW(src, config);
        }

        // Convert Mat back to ImageData
        const processedImageData = new ImageData(
            new Uint8ClampedArray(result.data),
            result.cols,
            result.rows
        );
        return processedImageData;
    } finally {
        src.delete();
        if (result) result.delete();
    }
}
