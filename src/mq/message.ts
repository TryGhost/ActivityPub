/**
 * Message from Fedify
 */
export interface FedifyMessage {
    id: string;
    activity?: {
        [key: string]: unknown;
        type?: string;
        object?: {
            [key: string]: unknown;
            type?: string;
        };
    };
    [key: string]: unknown;
}

/**
 * Remove sensitive data from a message before it is logged
 *
 * @param message Message to prepare
 */
export function toLoggableMessage(message: FedifyMessage) {
    const { keys: _keys, ...loggableMessage } = message;

    return loggableMessage;
}
