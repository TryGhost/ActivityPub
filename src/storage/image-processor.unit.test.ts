import { describe, expect, it, vi } from 'vitest';

import { crc32, deflateSync } from 'node:zlib';

import type { Logger } from '@logtape/logtape';
import sharp from 'sharp';

import { error, getError, isError, unsafeUnwrap } from '@/core/result';
import { ImageProcessor, withoutPngText } from '@/storage/image-processor';

const mockLogger = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
} as unknown as Logger;

async function createMockFile(
    type:
        | 'image/jpeg'
        | 'image/png'
        | 'image/webp'
        | 'image/heic'
        | 'image/heif'
        | 'image/gif',
    fileName: string,
    height = 100,
    width = 100,
): Promise<File> {
    const imageType = type.split('/')[1] as
        | 'jpeg'
        | 'png'
        | 'webp'
        | 'heic'
        | 'heif'
        | 'gif';

    // For HEIC/HEIF, we'll create a JPEG buffer since Sharp might not support HEIC in tests
    const formatForSharp =
        imageType === 'heic' || imageType === 'heif' ? 'jpeg' : imageType;

    const buffer = await sharp({
        create: {
            width,
            height,
            channels: 3,
            background: { r: 255, g: 0, b: 0 },
        },
    })
        .toFormat(formatForSharp as 'jpeg' | 'png' | 'webp' | 'gif')
        .toBuffer();

    return new File([new Uint8Array(buffer)], fileName, { type });
}

const red = {
    create: {
        width: 10,
        height: 10,
        channels: 3 as const,
        background: { r: 255, g: 0, b: 0 },
    },
};

function pngChunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);

    length.writeUInt32BE(data.length);

    const crc = Buffer.alloc(4);

    crc.writeUInt32BE(crc32(body));

    return Buffer.concat([length, body, crc]);
}

// Rewrites the dimensions in a PNG or HEIF header without changing the pixel data
function withDimensions(image: Buffer, width: number, height: number) {
    const size = Buffer.alloc(8);

    size.writeUInt32BE(width);
    size.writeUInt32BE(height, 4);

    if (image.toString('latin1', 12, 16) === 'IHDR') {
        const ihdr = Buffer.concat([size, image.subarray(24, 29)]);

        return Buffer.concat([
            image.subarray(0, 8),
            pngChunk('IHDR', ihdr),
            image.subarray(33),
        ]);
    }

    const ispe = image.indexOf('ispe');
    const patched = Buffer.from(image);

    size.copy(patched, ispe + 8);

    return patched;
}

describe('ImageProcessor', () => {
    describe('.validate()', () => {
        it('accepts JPEGs', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = await createMockFile('image/jpeg', 'image.jpg');
            const result = processor.validate(file);

            expect(isError(result)).toBe(false);
        });

        it('accepts PNGs', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = await createMockFile('image/png', 'image.png');
            const result = processor.validate(file);

            expect(isError(result)).toBe(false);
        });

        it('accepts WebPs', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = await createMockFile('image/webp', 'image.webp');
            const result = processor.validate(file);

            expect(isError(result)).toBe(false);
        });

        it('accepts HEICs', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = await createMockFile('image/heic', 'image.heic');
            const result = processor.validate(file);

            expect(isError(result)).toBe(false);
        });

        it('accepts HEIFs', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = await createMockFile('image/heif', 'image.heif');
            const result = processor.validate(file);

            expect(isError(result)).toBe(false);
        });

        it('accepts GIFs', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = await createMockFile('image/gif', 'image.gif');
            const result = processor.validate(file);

            expect(isError(result)).toBe(false);
        });

        it('returns an error if the file is too large', () => {
            const processor = new ImageProcessor(mockLogger);
            const file = new File(['a'.repeat(6 * 1024 * 1024)], 'image.jpg', {
                type: 'image/jpeg',
            });

            const result = processor.validate(file);

            expect(isError(result)).toBe(true);

            if (isError(result)) {
                expect(getError(result)).toBe('file-too-large');
            }
        });

        it('returns an error if the image format is not supported', async () => {
            const processor = new ImageProcessor(mockLogger);
            const file = new File(['test'], 'test.bmp', { type: 'image/bmp' });

            const result = processor.validate(file);

            expect(isError(result)).toBe(true);
            if (isError(result)) {
                expect(getError(result)).toBe('file-type-not-supported');
            }
        });
    });

    describe('.process()', () => {
        it('compresses a JPEG file and reduces its size to fit 2000x2000', async () => {
            const file = await createMockFile(
                'image/jpeg',
                'image.jpg',
                3000,
                3000,
            );
            const originalSize = file.size;

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(await processor.process(file));

            expect(processedFile.size).toBeLessThan(originalSize);
            expect(processedFile.name).toBe('image.jpg');
            expect(processedFile.type).toBe('image/jpeg');

            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();

            expect(metadata.format).toBe('jpeg');
            expect(metadata.width).toBeLessThanOrEqual(2000);
            expect(metadata.height).toBeLessThanOrEqual(2000);
        });

        it('compresses a PNG file and reduces its size to fit 2000x2000', async () => {
            const file = await createMockFile(
                'image/png',
                'image.png',
                3000,
                3000,
            );
            const originalSize = file.size;

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(await processor.process(file));

            expect(processedFile.size).toBeLessThan(originalSize);
            expect(processedFile.name).toBe('image.png');
            expect(processedFile.type).toBe('image/png');

            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();

            expect(metadata.format).toBe('png');
            expect(metadata.width).toBeLessThanOrEqual(2000);
            expect(metadata.height).toBeLessThanOrEqual(2000);
        });

        it('compresses a WebP file and reduces its size to fit 2000x2000', async () => {
            const file = await createMockFile(
                'image/webp',
                'image.webp',
                3000,
                3000,
            );
            const originalSize = file.size;

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(await processor.process(file));

            expect(processedFile.size).toBeLessThan(originalSize);
            expect(processedFile.name).toBe('image.webp');
            expect(processedFile.type).toBe('image/webp');

            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();

            expect(metadata.format).toBe('webp');
            expect(metadata.width).toBeLessThanOrEqual(2000);
            expect(metadata.height).toBeLessThanOrEqual(2000);
        });

        it('supports resizing large portrait images to fit 2000x2000', async () => {
            const height = 4000;
            const width = 1000;
            const file = await createMockFile(
                'image/webp',
                'portrait.webp',
                width,
                height,
            );
            const originalSize = file.size;

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(await processor.process(file));

            expect(processedFile.size).toBeLessThan(originalSize);

            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();

            expect(metadata.format).toBe('webp');
            expect(metadata.width).toBeLessThanOrEqual(2000);
            expect(metadata.height).toBeLessThanOrEqual(2000);
        });

        it('supports resizing large landscape images to fit 2000x2000', async () => {
            const height = 1000;
            const width = 4000;
            const file = await createMockFile(
                'image/webp',
                'landscape.webp',
                width,
                height,
            );
            const originalSize = file.size;

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(await processor.process(file));

            expect(processedFile.size).toBeLessThan(originalSize);

            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();

            expect(metadata.format).toBe('webp');
            expect(metadata.width).toBeLessThanOrEqual(2000);
            expect(metadata.height).toBeLessThanOrEqual(2000);
        });

        it('does not enlarge small images beyond their original size to fit 2000x2000', async () => {
            const file = await createMockFile(
                'image/jpeg',
                'small-file.jpg',
                400,
                600,
            );

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(await processor.process(file));

            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();

            expect(metadata.width).toEqual(600);
            expect(metadata.height).toEqual(400);
            expect(metadata.format).toBe('jpeg');
        });

        it('converts HEIC file to JPEG format for web compatibility', async () => {
            const heicFile = await createMockFile('image/heic', 'photo.heic');

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(
                await processor.process(heicFile),
            );

            expect(processedFile.name).toBe('photo.jpg');
            expect(processedFile.type).toBe('image/jpeg');

            // Verify the output is JPEG format
            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();
            expect(metadata.format).toBe('jpeg');
        });

        it('converts HEIF file to JPEG format for web compatibility', async () => {
            const heifFile = await createMockFile('image/heif', 'photo.heif');

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(
                await processor.process(heifFile),
            );

            expect(processedFile.name).toBe('photo.jpg');
            expect(processedFile.type).toBe('image/jpeg');

            // Verify the output is JPEG format
            const buffer = Buffer.from(await processedFile.arrayBuffer());
            const metadata = await sharp(buffer).metadata();
            expect(metadata.format).toBe('jpeg');
        });

        it('returns original file for GIFs, as commpression may produce larger files than the input', async () => {
            const gifFile = await createMockFile(
                'image/gif',
                'photo.gif',
                3000,
                3000,
            );

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(
                await processor.process(gifFile),
            );

            expect(processedFile).toBe(gifFile);
            expect(processedFile.name).toBe('photo.gif');
            expect(processedFile.type).toBe('image/gif');
        });

        it('returns original file for unsupported types', async () => {
            const textContent = 'hello world';
            const unsupportedFile = new File([textContent], 'test.txt', {
                type: 'text/plain',
            });
            const originalSize = unsupportedFile.size;

            const processor = new ImageProcessor(mockLogger);
            const processedFile = unsafeUnwrap(
                await processor.process(unsupportedFile),
            );

            expect(processedFile.size).toEqual(originalSize);
            expect(processedFile.name).toBe('test.txt');
            expect(processedFile.type).toBe('text/plain');

            const text = await processedFile.text();
            expect(text).toBe(textContent);
        });

        it('returns an error if processing fails', async () => {
            const file = await createMockFile(
                'image/jpeg',
                'my-img.jpg',
                1000,
                1000,
            );

            const sharpSpy = vi
                .spyOn(sharp.prototype, 'toBuffer')
                .mockImplementation(() => {
                    throw new Error('Simulated sharp failure');
                });

            const processor = new ImageProcessor(mockLogger);
            const result = await processor.process(file);

            sharpSpy.mockRestore();

            expect(result).toEqual(error('file-type-not-supported'));
        });

        it('processes one image at a time', async () => {
            const files = await Promise.all([
                createMockFile('image/jpeg', 'a.jpg'),
                createMockFile('image/png', 'b.png'),
                createMockFile('image/webp', 'c.webp'),
            ]);

            let active = 0;
            let maxActive = 0;

            const sharpSpy = vi
                .spyOn(sharp.prototype, 'toBuffer')
                .mockImplementation(async () => {
                    active++;

                    maxActive = Math.max(maxActive, active);

                    await new Promise((resolve) => setTimeout(resolve, 10));

                    active--;

                    return Buffer.from([]);
                });

            const processor = new ImageProcessor(mockLogger);
            const results = await Promise.all(
                files.map((file) => processor.process(file)),
            );

            sharpSpy.mockRestore();

            expect(results.map(isError)).toEqual([false, false, false]);
            expect(maxActive).toBe(1);
        });

        it('returns an error if the image has more than 50 megapixels', async () => {
            const png = await sharp(red).png().toBuffer();
            const file = new File([withDimensions(png, 8000, 7000)], 'a.png', {
                type: 'image/png',
            });

            const result = await new ImageProcessor(mockLogger).process(file);

            expect(result).toEqual(error('file-too-large'));
        });

        it('returns an error if a HEIF image has more than 20 megapixels', async () => {
            const avif = await sharp(red).avif().toBuffer();
            const file = new File(
                [withDimensions(avif, 5000, 5000)],
                'a.heic',
                {
                    type: 'image/heic',
                },
            );

            const result = await new ImageProcessor(mockLogger).process(file);

            expect(result).toEqual(error('file-too-large'));
        });

        it('returns an error if the content is not an accepted image format', async () => {
            const svg =
                '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
            const file = new File([svg], 'a.png', { type: 'image/png' });

            const result = await new ImageProcessor(mockLogger).process(file);

            expect(result).toEqual(error('file-type-not-supported'));
        });
    });

    describe('withoutPngText()', () => {
        it('removes compressed text chunks and keeps the image', async () => {
            const png = await sharp(red).png().toBuffer();
            const text = (keyword: string, compressed: boolean) =>
                Buffer.concat([
                    Buffer.from(`${keyword}\0`, 'latin1'),
                    compressed
                        ? Buffer.concat([
                              Buffer.from([0]),
                              deflateSync('compressed'),
                          ])
                        : Buffer.from('plain'),
                ]);
            const input = Buffer.concat([
                png.subarray(0, 33),
                pngChunk('zTXt', text('z', true)),
                pngChunk('tEXt', text('t', false)),
                pngChunk(
                    'iTXt',
                    Buffer.concat([
                        Buffer.from('i\0\x01\0\0\0', 'latin1'),
                        deflateSync('compressed'),
                    ]),
                ),
                png.subarray(33),
            ]);

            const before = await sharp(input).metadata();
            const after = await sharp(withoutPngText(input)).metadata();

            expect(before.comments?.map((c) => c.keyword)).toEqual([
                'z',
                't',
                'i',
            ]);
            expect(after.comments?.map((c) => c.keyword)).toEqual(['t']);
            expect(after.width).toBe(10);
        });
    });
});
