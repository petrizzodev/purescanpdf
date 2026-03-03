// Shared types across the application

export type ProcessingMode = "bw" | "gray" | "color";

export interface ProcessingConfig {
    mode: ProcessingMode;
    dpi: number;
    /** Block size for adaptive threshold (must be odd, >= 3) */
    blockSize: number;
    /** Constant subtracted from mean in adaptive threshold */
    C: number;
    /** Dilate kernel size for background estimation */
    bgKernelSize: number;
    /** Morphological close kernel size for noise removal */
    morphKernelSize: number;
}

export const MODE_DEFAULTS: Record<ProcessingMode, ProcessingConfig> = {
    bw: {
        mode: "bw",
        dpi: 200,
        blockSize: 31,
        C: 15,
        bgKernelSize: 75,
        morphKernelSize: 2,
    },
    gray: {
        mode: "gray",
        dpi: 180,
        blockSize: 51,
        C: 8,
        bgKernelSize: 100,
        morphKernelSize: 1,
    },
    color: {
        mode: "color",
        dpi: 180,
        blockSize: 51,
        C: 8,
        bgKernelSize: 100,
        morphKernelSize: 1,
    },
};

// Messages sent TO the worker
export type WorkerInMessage =
    | {
        type: "PROCESS_PAGE";
        pageIndex: number;
        imageData: ImageData;
        config: ProcessingConfig;
    };

// Messages received FROM the worker
export type WorkerOutMessage =
    | {
        type: "PAGE_DONE";
        pageIndex: number;
        dataUrl: string;
        width: number;
        height: number;
    }
    | {
        type: "PAGE_ERROR";
        pageIndex: number;
        error: string;
    }
    | {
        type: "OPENCV_READY";
    };

export interface PageState {
    index: number;
    status: "pending" | "rendering" | "processing" | "done" | "error";
    originalDataUrl?: string;
    processedDataUrl?: string;
    error?: string;
    width?: number;
    height?: number;
}

export interface AppState {
    phase: "idle" | "loading" | "processing" | "assembling" | "done" | "error";
    fileName: string;
    pageCount: number;
    pages: PageState[];
    mode: ProcessingMode;
    dpi: number;
    progress: number;
    downloadUrl?: string;
    error?: string;
}

export const MAX_FILE_SIZE_MB = 30;
export const MAX_PAGES = 40;
