import type { Logger } from '@logtape/logtape';
import sharp from 'sharp';

import { error, ok, type Result } from '@/core/result';

export type ValidationError = 'file-too-large' | 'file-type-not-supported';

const ALLOWED_IMAGE_TYPES = [
    'image/jpg',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif',
    'image/gif',
];

// sharp picks the decoder from the content, so only allow the formats we accept
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
    operation: [
        'VipsForeignLoadJpegBuffer',
        'VipsForeignLoadPngBuffer',
        'VipsForeignLoadWebpBuffer',
        'VipsForeignLoadHeifBuffer',
    ],
});

// Each upload is processed once, so caching only holds on to decoded memory
sharp.cache(false);

// Decoding memory grows with pixel count, and HEIF uses the most per pixel
const MAX_PIXELS = 50_000_000;
const MAX_HEIF_PIXELS = 20_000_000;

const PNG_SIGNATURE = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

// sharp inflates compressed PNG text while reading the header, and the output
// drops metadata anyway, so remove those chunks before decoding
export function withoutPngText(input: Buffer): Buffer {
    if (!input.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return input;
    }

    const kept = [input.subarray(0, 8)];

    let offset = 8;

    while (offset + 12 <= input.length) {
        const end = offset + 12 + input.readUInt32BE(offset);
        const type = input.toString('latin1', offset + 4, offset + 8);

        if (type !== 'zTXt' && type !== 'iTXt') {
            kept.push(input.subarray(offset, end));
        }

        offset = end;
    }

    kept.push(input.subarray(offset));

    return Buffer.concat(kept);
}

export class ImageProcessor {
    // Images are decoded one at a time so their memory use doesn't add up
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly logging: Logger) {}

    validate(file: File): Result<boolean, ValidationError> {
        if (file.size > 5 * 1024 * 1024) {
            return error('file-too-large');
        }

        if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
            return error('file-type-not-supported');
        }

        return ok(true);
    }

    process(file: File): Promise<Result<File, ValidationError>> {
        const result = this.queue.then(() => this.decode(file));

        this.queue = result.catch(() => {});

        return result;
    }

    private async decode(file: File): Promise<Result<File, ValidationError>> {
        try {
            const fileBuffer = withoutPngText(
                Buffer.from(await file.arrayBuffer()),
            );

            const basePipeline = sharp(fileBuffer, { animated: true })
                .rotate()
                .resize({
                    width: 2000,
                    height: 2000,
                    fit: 'inside',
                    withoutEnlargement: true,
                });

            let pipeline = basePipeline;
            let targetType = file.type;
            let targetName = file.name;

            switch (file.type) {
                case 'image/jpeg':
                case 'image/jpg':
                    pipeline = basePipeline.jpeg({ quality: 75 });
                    break;
                case 'image/png':
                    pipeline = basePipeline.png({ compressionLevel: 9 });
                    break;
                case 'image/webp':
                    pipeline = basePipeline.webp({ quality: 75 });
                    break;
                // Note: HEIC/HEIF are converted to JPEG for web compatibility
                case 'image/heic':
                case 'image/heif':
                    pipeline = basePipeline.jpeg({ quality: 75 });
                    targetType = 'image/jpeg';
                    targetName = file.name.replace(/\.(heic|heif)$/i, '.jpg');
                    break;
                // Note: GIFs are not compressed, as compression may produce larger files than the input
                // See: https://github.com/lovell/sharp/issues/3610)
                case 'image/gif':
                    return ok(file);
                default:
                    return ok(file);
            }

            // With animated: true the height covers every frame
            const { format, width = 0, height = 0 } = await pipeline.metadata();
            const maxPixels = format === 'heif' ? MAX_HEIF_PIXELS : MAX_PIXELS;

            if (width * height > maxPixels) {
                return error('file-too-large');
            }

            const processed = await pipeline.toBuffer();

            return ok(
                new File([new Uint8Array(processed)], targetName, {
                    type: targetType,
                }),
            );
        } catch (err) {
            this.logging.error('Image processing failed', {
                error: err,
                fileName: file.name,
                fileType: file.type,
            });

            return error('file-type-not-supported');
        }
    }
}
