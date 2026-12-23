// Phone photos -> the robot camera's geometry: EXIF orientation applied,
// centre-cropped to the target aspect (4:3), resized to e.g. 640 x 480, JPEG.
// Masks imported with an image go through the same crop with
// cropResizeNearest, so they stay aligned.

export interface Crop { sx: number; sy: number; sw: number; sh: number }

/** Largest centred rectangle with aspect outW:outH inside a srcW x srcH image. */
export function centerCrop(srcW: number, srcH: number, outW: number, outH: number): Crop {
    const target = outW / outH;
    if (srcW / srcH > target) {
        const sw = Math.round(srcH * target);
        return { sx: Math.floor((srcW - sw) / 2), sy: 0, sw, sh: srcH };
    }
    const sh = Math.round(srcW / target);
    return { sx: 0, sy: Math.floor((srcH - sh) / 2), sw: srcW, sh };
}

export interface NormalizedImage {
    blob: Blob;
    width: number;
    height: number;
    /** Size after EXIF orientation, before cropping. */
    sourceWidth: number;
    sourceHeight: number;
    crop: Crop;
}

export async function normalizeImage(file: Blob, outW: number, outH: number, quality = 0.9): Promise<NormalizedImage> {
    // 'from-image' applies the EXIF orientation, so portrait phone shots come in upright.
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
        const crop = centerCrop(bmp.width, bmp.height, outW, outH);
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d')!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, outW, outH);
        const blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not encode JPEG'))), 'image/jpeg', quality));
        return { blob, width: outW, height: outH, sourceWidth: bmp.width, sourceHeight: bmp.height, crop };
    } finally {
        bmp.close();
    }
}

/**
 * Decodes a mask PNG to raw RGBA with no colour management or premultiplying,
 * so grey values and palette colours come back exactly as stored.
 */
export async function decodeMaskPixels(file: Blob): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
    const bmp = await createImageBitmap(file, {
        colorSpaceConversion: 'none', premultiplyAlpha: 'none', imageOrientation: 'none',
    });
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bmp, 0, 0);
        return { width: bmp.width, height: bmp.height, rgba: ctx.getImageData(0, 0, bmp.width, bmp.height).data };
    } finally {
        bmp.close();
    }
}
