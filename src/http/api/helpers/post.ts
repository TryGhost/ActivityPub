import type { Account } from '@/account/account.entity';
import { getAccountHandle, getAccountHandleHost } from '@/account/utils';
import { normalizePlainText, sanitizeHtmlForInline } from '@/helpers/html';
import type { AuthorDTO, PostDTO, QuotedPostDTO } from '@/http/api/types';
import type { Post } from '@/post/post.entity';

function accountToAuthorDTO(
    account: Account,
    followedByMe: boolean,
): AuthorDTO {
    return {
        id: account.apId.href,
        name: account.name || '',
        handle: getAccountHandle(
            getAccountHandleHost(account),
            account.username,
        ),
        avatarUrl: account.avatarUrl?.href || '',
        url: account.url.href,
        followedByMe,
    };
}

export function postToDTO(
    post: Post,
    meta: {
        authoredByMe: boolean;
        likedByMe: boolean;
        repostedByMe: boolean;
        repostedBy: Account | null;
        followingAuthor: boolean;
        followingReposter: boolean;
        quote?: QuotedPostDTO | null;
    } = {
        authoredByMe: false,
        likedByMe: false,
        repostedByMe: false,
        repostedBy: null,
        followingAuthor: false,
        followingReposter: false,
    },
): PostDTO {
    return {
        id: post.apId.href,
        type: post.type,
        title: normalizePlainText(post.title ?? ''),
        excerpt: post.excerpt ?? '',
        summary: post.summary ?? null,
        sensitive: post.sensitive,
        contentWarning: post.contentWarning ?? null,
        content: sanitizeHtmlForInline(post.content ?? ''),
        url: post.url.href,
        featureImageUrl: post.imageUrl?.href ?? null,
        publishedAt: post.publishedAt,
        likeCount: post.likeCount,
        likedByMe: meta.likedByMe,
        replyCount: post.replyCount,
        readingTimeMinutes: post.readingTimeMinutes,
        attachments: post.attachments.map((attachment) => {
            return {
                name: attachment.name ?? '',
                type: attachment.type ?? '',
                mediaType: attachment.mediaType ?? '',
                url: attachment.url.href,
            };
        }),
        author: accountToAuthorDTO(post.author, meta.followingAuthor),
        authoredByMe: meta.authoredByMe,
        repostCount: post.repostCount,
        repostedByMe: meta.repostedByMe,
        repostedBy: meta.repostedBy
            ? accountToAuthorDTO(meta.repostedBy, meta.followingReposter)
            : null,
        inReplyTo: null,
        metadata: post.metadata ?? {
            ghostAuthors: [],
        },
        quote: meta.quote ?? null,
    };
}
