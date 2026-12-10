import { type Bucket, Storage } from '@google-cloud/storage';
import type { Logger } from '@logtape/logtape';
import { PassThroughClient } from 'google-auth-library';

import { error, ok, type Result } from '@/core/result';
import type {
    StorageAdapter,
    StorageError,
    VerificationError,
} from '@/storage/adapters/storage-adapter';

export class GCPStorageAdapter implements StorageAdapter {
    private storage: Storage;
    private bucket: Bucket;

    constructor(
        private readonly bucketName: string,
        private readonly logging: Logger,
        private readonly emulatorHost?: string,
        private readonly gcsLocalStorageHostingUrl?: string,
    ) {
        if (this.emulatorHost) {
            this.storage = new Storage({
                apiEndpoint: this.emulatorHost,
                projectId: 'activitypub',
                // The emulator accepts unauthenticated requests
                authClient: new PassThroughClient(),
            });

            this.bucket = this.storage.bucket(this.bucketName);
            return;
        }

        try {
            this.storage = new Storage();
            this.bucket = this.storage.bucket(this.bucketName);
        } catch (err) {
            throw new Error(`Failed to create storage instance ${err}`);
        }
    }

    async save(
        file: File,
        path: string,
    ): Promise<Result<string, StorageError>> {
        try {
            const arrayBuffer = await file.arrayBuffer();
            await this.bucket.file(path).save(Buffer.from(arrayBuffer), {
                metadata: {
                    contentType: file.type,
                },
                // resumable uploads (default: true) use a session and chunked uploads.
                // Disabled it in dev/testing because resumable mode can be unreliable with GCS emulators.
                // This is fine for small files like images in dev/testing.
                resumable: !this.emulatorHost,
            });

            // When using the GCS emulator, we need to construct a custom URL since the emulator runs on localhost
            // and doesn't support the standard publicUrl() method. In production, we use the bucket's publicUrl() method
            // which generates a proper Google Cloud Storage URL.
            let fileUrl: string;
            if (this.emulatorHost) {
                if (!this.gcsLocalStorageHostingUrl) {
                    this.logging.error(
                        'GCS_LOCAL_STORAGE_HOSTING_URL is not set for local environment',
                    );
                    return error('error-saving-file');
                }
                fileUrl = `${this.gcsLocalStorageHostingUrl}/${path}`;
            } else {
                fileUrl = this.bucket.file(path).publicUrl();
            }

            return ok(fileUrl);
        } catch (err) {
            this.logging.error('Failed to save file to GCP bucket {error}', {
                error: err,
                file,
                path,
            });
            return error('error-saving-file');
        }
    }

    async verifyFileUrl(url: URL): Promise<Result<boolean, VerificationError>> {
        // Check if we're using the GCS emulator and verify the URL matches the nginx proxy path pattern
        if (this.emulatorHost) {
            if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                return error('invalid-url');
            }

            if (!url.pathname.startsWith('/.ghost/activitypub/gcs/')) {
                return error('invalid-url');
            }

            return ok(true);
        }

        // Verify if the URL matches the standard Google Cloud Storage public URL pattern for our bucket
        if (
            url.protocol !== 'https:' ||
            url.host !== 'storage.googleapis.com'
        ) {
            return error('invalid-url');
        }

        // Extract the file path from the URL by removing the bucket prefix
        const bucketPrefix = `/${this.bucketName}/`;
        if (!url.pathname.startsWith(bucketPrefix)) {
            return error('invalid-file-path');
        }

        let filePath = url.pathname.slice(bucketPrefix.length);
        if (!filePath) {
            return error('invalid-file-path');
        }

        // URL-decode the filePath to handle any special characters
        try {
            filePath = decodeURIComponent(filePath);
        } catch (_err) {
            return error('invalid-file-path');
        }

        // Verify that the file actually exists in our bucket
        try {
            const [exists] = await this.bucket.file(filePath).exists();
            if (!exists) {
                return error('file-not-found');
            }
        } catch (_err) {
            return error('file-not-found');
        }

        return ok(true);
    }
}
