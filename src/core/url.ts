export function parseURL(input: unknown): URL | null {
    try {
        return new URL(input as string | URL);
    } catch (_err) {
        return null;
    }
}

export function parseHttpURL(input: unknown): URL | null {
    const url = parseURL(input);

    if (url === null) {
        return null;
    }

    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}
