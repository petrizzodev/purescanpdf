/**
 * Web Worker – processes one PDF page at a time.
 *
 * It:
 *  1. Waits for OpenCV.js to be ready (injected via importScripts)
 *  2. Receives PROCESS_PAGE messages from the main thread
 *  3. Runs the image pipeline and posts back PAGE_DONE / PAGE_ERROR
 *
 * Because Next.js compiles this as a plain JS file, we use a .ts extension
 * but it must live in /public and be loaded via `new Worker('/workers/cv-worker.js')`.
 * See /public/workers/cv-worker.js for the final compiled version that uses importScripts.
 */

// This file is not directly executed; it is a TS reference compiled to cv-worker.js
// The actual worker is in public/workers/cv-worker.js (plain JS using importScripts)
// This file exists for IDE type checking and documentation purposes.
export { };
