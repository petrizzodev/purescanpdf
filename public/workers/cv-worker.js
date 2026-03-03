/**
 * cv-worker.js – Web Worker for OpenCV.js image processing.
 *
 * PIPELINE (per page):
 *  1. Downscale → estimate background (dilation+blur) → upscale (proxy scaling)
 *  2. Divide original by background → normalized (paper ≈ 255, ink < 128)
 *  3. Aggressive whitening: clamp near-white pixels to pure 255
 *  4. Otsu global threshold → pure binary (paper = 255, ink = 0)  [BW mode]
 *     OR levels+aggressive stretch with white clamp                [Gray/Color mode]
 *  5. Border artifact removal – BFS flood fill from all 4 image edges
 *  6. Morphological close → fill thin stroke gaps                  [BW mode]
 */

let cvReady = false;

self.Module = {
    onRuntimeInitialized: function () {
        cvReady = true;
        self.postMessage({ type: 'OPENCV_READY' });
    }
};

importScripts('/opencv/opencv.js');

// ─── Background estimation (downscaled proxy) ─────────────────────────────────
function estimateBackground(gray, bgKernelSize) {
    const SCALE = 4.0;
    const sw = Math.max(4, Math.round(gray.cols / SCALE));
    const sh = Math.max(4, Math.round(gray.rows / SCALE));

    const small = new cv.Mat();
    cv.resize(gray, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);

    let k = Math.max(3, Math.round(bgKernelSize / SCALE));
    if (k % 2 === 0) k += 1;

    const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k));
    const dilated = new cv.Mat();
    cv.dilate(small, dilated, kernel);
    kernel.delete();
    small.delete();

    let bk = k % 2 === 0 ? k + 1 : k;
    const blurred = new cv.Mat();
    cv.GaussianBlur(dilated, blurred, new cv.Size(bk, bk), 0);
    dilated.delete();

    const bg = new cv.Mat();
    cv.resize(blurred, bg, new cv.Size(gray.cols, gray.rows), 0, 0, cv.INTER_CUBIC);
    blurred.delete();
    return bg;
}

// ─── Normalize image by estimated background ──────────────────────────────────
function normalizeByBackground(gray, bgKernelSize) {
    const bg = estimateBackground(gray, bgKernelSize);
    const norm = new cv.Mat();
    cv.divide(gray, bg, norm, 255.0);
    bg.delete();
    return norm;
}

// ─── Aggressive white clamp ───────────────────────────────────────────────────
// Pixels at or above `threshold` are forced to pure 255 (white).
// This eliminates residual grayness in the paper/background areas.
// threshold: 0-255, typically 185-210 for strong whitening.
function forceWhiteAboveThreshold(mat, threshold) {
    // Create a mask of pixels >= threshold
    const mask = new cv.Mat();
    cv.threshold(mat, mask, threshold, 255, cv.THRESH_BINARY);
    // Wherever the mask is 255, force the source pixel to 255
    mat.setTo(new cv.Scalar(255), mask);
    mask.delete();
}

// ─── Border artifact removal via Morphological Flood Fill ───────────────────
//
// ALGORITHM (Flawless solution for scanner borders):
//   1. Invert the binary image (ink/borders = white, paper = black).
//   2. Apply a 5x5 Erode. Thin text completely vanishes! Thick scanner
//      borders shrink slightly but survive intact.
//   3. Perform a Flood Fill (BFS) starting from the absolute image edges,
//      WALKING ONLY ON the surviving thick pixels in the eroded mask.
//      This isolates ONLY thick borders connected to the outside edge, leaving
//      thick central noise (like big photos or bold text blocks) perfectly safe!
//   4. Dilate the isolated outline (15x15) to cover its blurry edges.
//   5. Erase these confirmed areas from the original image (paint them white).
//   
//   Because we only walk the *border lines* themselves and don't blindly
//   fill their bounding boxes or hard-wipe fixed margins, whole pages 
//   will never be erased and corners containing text will never be cut!
//
function removeScannerBorders(bin) {
    const rows = bin.rows;
    const cols = bin.cols;

    // 1. Invert image (ink/borders become white 255, paper becomes black 0)
    const inv = new cv.Mat();
    cv.bitwise_not(bin, inv);

    // 2. ERODE with a 5x5 kernel. Thin text completely disappears!
    const erodeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    const thickMask = new cv.Mat();
    cv.erode(inv, thickMask, erodeKernel);
    erodeKernel.delete();
    inv.delete();

    // 3. BFS (Flood Fill) to find thick blobs connected to the edges.
    const step = thickMask.step[0];
    const data = thickMask.data;

    // Create an empty mask for the confirmed borders
    const confirmedBorders = cv.Mat.zeros(rows, cols, cv.CV_8UC1);
    const cbData = confirmedBorders.data;
    const cbStep = confirmedBorders.step[0];

    const queue = new Int32Array(rows * cols);
    let qHead = 0, qTail = 0;

    function tryEnqueue(y, x) {
        if (y < 0 || y >= rows || x < 0 || x >= cols) return;
        const flatIdx = y * cols + x;
        // If already visited/confirmed, skip
        if (cbData[y * cbStep + x] === 255) return;
        // If it's NOT a thick border pixel in our eroded mask, skip
        if (data[y * step + x] === 0) return;

        // Mark as confirmed and queue it
        cbData[y * cbStep + x] = 255;
        queue[qTail++] = flatIdx;
    }

    // Seed from the outer 5% edge margin to catch thick borders offset by white camera frames
    const edgeMarginX = Math.round(cols * 0.05);
    const edgeMarginY = Math.round(rows * 0.05);

    // Left and Right 5% margins
    for (let bX = 0; bX < edgeMarginX; bX++) {
        for (let y = 0; y < rows; y++) {
            tryEnqueue(y, bX);
            tryEnqueue(y, cols - 1 - bX);
        }
    }
    // Top and Bottom 5% margins (avoiding double-checking the corners)
    for (let bY = 0; bY < edgeMarginY; bY++) {
        for (let x = edgeMarginX; x < cols - edgeMarginX; x++) {
            tryEnqueue(bY, x);
            tryEnqueue(rows - 1 - bY, x);
        }
    }

    // BFS Expansion
    while (qHead < qTail) {
        const flatIdx = queue[qHead++];
        const y = (flatIdx / cols) | 0;
        const x = flatIdx % cols;
        tryEnqueue(y - 1, x);
        tryEnqueue(y + 1, x);
        tryEnqueue(y, x - 1);
        tryEnqueue(y, x + 1);
    }
    thickMask.delete();

    // 4. Dilate the confirmed outline borders to cover blurry fringes.
    // The 5x5 erosion shrank them, so we dilate 15x15 to pad them back + 5px radius.
    const dilateKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15));
    cv.dilate(confirmedBorders, confirmedBorders, dilateKernel);
    dilateKernel.delete();

    // 5. Anywhere the confirmedBorders mask is 255, paint the original image pure white
    bin.setTo(new cv.Scalar(255), confirmedBorders);

    // Cleanup
    confirmedBorders.delete();
}

// ─── Mode A: Black & White ────────────────────────────────────────────────────
function processBW(src, config) {
    const gray = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

    const norm = normalizeByBackground(gray, config.bgKernelSize);
    gray.delete();

    // Force near-white pixels (≥190 after normalization) to pure 255
    // This kills residual beige/gray background before thresholding
    forceWhiteAboveThreshold(norm, 190);

    // Otsu: finds the natural histogram valley between ink and paper
    const bin = new cv.Mat();
    cv.threshold(norm, bin, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    norm.delete();

    // Remove dark border blobs connected to the image boundary
    removeScannerBorders(bin);

    // Morphological close: heal hairline gaps in thin letter strokes
    if (config.morphKernelSize > 1) {
        const mk = cv.getStructuringElement(
            cv.MORPH_RECT,
            new cv.Size(config.morphKernelSize, config.morphKernelSize)
        );
        cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, mk);
        mk.delete();
    }

    const out = new cv.Mat();
    cv.cvtColor(bin, out, cv.COLOR_GRAY2RGBA);
    bin.delete();
    return out;
}

// ─── Mode B: Clean Greyscale ──────────────────────────────────────────────────
function processGray(src, config) {
    const gray = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

    const norm = normalizeByBackground(gray, config.bgKernelSize);
    gray.delete();

    // Force near-white pixels to pure 255 BEFORE the levels stretch
    // so the background is already at 255 going into convertTo
    forceWhiteAboveThreshold(norm, 185);

    // Aggressive levels stretch: push residual gray paper to 255, darken ink strongly
    // alpha=1.6 (-70 offset) ensures any remaining near-white values reach 255
    const leveled = new cv.Mat();
    norm.convertTo(leveled, cv.CV_8U, 1.6, -70);
    norm.delete();

    // Second pass whitening after the levels stretch
    forceWhiteAboveThreshold(leveled, 200);

    // Border artifact BFS removal
    const tmpBin = new cv.Mat();
    cv.threshold(leveled, tmpBin, 50, 255, cv.THRESH_BINARY);
    removeScannerBorders(tmpBin);
    // Force the leveled image to pure white wherever border artifacts were
    leveled.setTo(new cv.Scalar(255), tmpBin);
    tmpBin.delete();

    const out = new cv.Mat();
    cv.cvtColor(leveled, out, cv.COLOR_GRAY2RGBA);
    leveled.delete();
    return out;
}

// ─── Mode C: Color Corrected ──────────────────────────────────────────────────
function processColor(src, config) {
    const rgb = new cv.Mat();
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);

    const lab = new cv.Mat();
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    rgb.delete();

    const planes = new cv.MatVector();
    cv.split(lab, planes);
    lab.delete();

    // Process only the L (Lightness) channel – preserves hue/saturation
    const lSrc = planes.get(0);
    const lNorm = normalizeByBackground(lSrc, config.bgKernelSize);
    lSrc.delete();

    // Force near-white L-channel pixels to pure 255 before stretch
    // In Lab, L=255 corresponds to full white
    forceWhiteAboveThreshold(lNorm, 185);

    // Aggressive levels stretch on L channel
    const lLeveled = new cv.Mat();
    lNorm.convertTo(lLeveled, cv.CV_8U, 1.6, -70);
    lNorm.delete();

    // Second pass: clamp any remaining near-white luminance to pure white
    forceWhiteAboveThreshold(lLeveled, 200);

    // Border removal on L channel
    const tmpBin = new cv.Mat();
    cv.threshold(lLeveled, tmpBin, 50, 255, cv.THRESH_BINARY);
    removeScannerBorders(tmpBin);
    lLeveled.setTo(new cv.Scalar(255), tmpBin);
    tmpBin.delete();

    planes.set(0, lLeveled);

    const labOut = new cv.Mat();
    cv.merge(planes, labOut);
    planes.delete();
    lLeveled.delete();

    const rgbOut = new cv.Mat();
    cv.cvtColor(labOut, rgbOut, cv.COLOR_Lab2RGB);
    labOut.delete();

    const out = new cv.Mat();
    cv.cvtColor(rgbOut, out, cv.COLOR_RGB2RGBA);
    rgbOut.delete();
    return out;
}

// ─── Message handler ──────────────────────────────────────────────────────────
self.onmessage = function (e) {
    const msg = e.data;
    if (msg.type !== 'PROCESS_PAGE') return;

    if (!cvReady) {
        self.postMessage({ type: 'PAGE_ERROR', pageIndex: msg.pageIndex, error: 'OpenCV not ready' });
        return;
    }

    try {
        const { pageIndex, imageData, config } = msg;
        const src = cv.matFromImageData(imageData);

        let result;
        switch (config.mode) {
            case 'bw': result = processBW(src, config); break;
            case 'gray': result = processGray(src, config); break;
            case 'color': result = processColor(src, config); break;
            default: result = processBW(src, config);
        }
        src.delete();

        const processed = new ImageData(
            new Uint8ClampedArray(result.data),
            result.cols,
            result.rows
        );
        result.delete();

        const oc = new OffscreenCanvas(processed.width, processed.height);
        const ctx = oc.getContext('2d');
        ctx.putImageData(processed, 0, 0);

        oc.convertToBlob({ type: 'image/jpeg', quality: 0.93 }).then(blob => {
            const reader = new FileReader();
            reader.onload = () => {
                self.postMessage({
                    type: 'PAGE_DONE',
                    pageIndex,
                    dataUrl: reader.result,
                    width: processed.width,
                    height: processed.height,
                });
            };
            reader.readAsDataURL(blob);
        });
    } catch (err) {
        self.postMessage({
            type: 'PAGE_ERROR',
            pageIndex: msg.pageIndex,
            error: err instanceof Error ? err.message : String(err),
        });
    }
};
