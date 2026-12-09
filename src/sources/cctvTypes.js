/**
 * Canonicalize a CCTV feed type string to one of:
 * 'image', 'mjpeg', 'mp4', 'webm', 'hls', 'youtube', or pass-through.
 *
 * @param {string} value - Raw feed type (e.g. 'jpeg', 'mjpg', 'video', 'stream', 'yt').
 * @returns {string} Normalized feed type.
 */
export function normalizeFeedType(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return 'image';
  if (raw === 'jpeg' || raw === 'jpg' || raw === 'png') return 'image';
  if (raw === 'mjpg') return 'mjpeg';
  if (raw === 'video') return 'mp4';
  if (raw === 'stream') return 'hls';
  if (raw === 'yt' || raw === 'youtube-live' || raw === 'youtube_live')
    return 'youtube';
  return raw;
}

/**
 * Check whether a normalized feed type uses native `<video>` / HLS playback.
 *
 * @param {string} feedType
 * @returns {boolean}
 */
export function isVideoFeedType(feedType) {
  return feedType === 'mp4' || feedType === 'webm' || feedType === 'hls';
}

/**
 * Check whether a normalized feed type is an embedded player (e.g. YouTube Live).
 *
 * @param {string} feedType
 * @returns {boolean}
 */
export function isEmbedFeedType(feedType) {
  return normalizeFeedType(feedType) === 'youtube';
}

/**
 * Check whether a feed type delivers continuous motion/video (native video,
 * MJPEG stream, or embedded YouTube Live) rather than static periodic snapshots.
 *
 * @param {string} feedType
 * @returns {boolean}
 */
export function isLiveStreamFeedType(feedType) {
  const normalized = normalizeFeedType(feedType);
  return (
    normalized === 'mp4' ||
    normalized === 'webm' ||
    normalized === 'hls' ||
    normalized === 'mjpeg' ||
    normalized === 'youtube'
  );
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Extract an 11-character YouTube video/live ID from a raw ID or official URL
 * (`youtube.com/watch?v=...`, `youtube.com/live/...`, `youtube.com/embed/...`,
 * `youtu.be/...`, `youtube-nocookie.com/embed/...`). Returns null if invalid.
 *
 * @param {string} input
 * @returns {string|null}
 */
export function extractYouTubeVideoId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (YOUTUBE_ID_RE.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return YOUTUBE_ID_RE.test(id) ? id : null;
    }
    if (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtube-nocookie.com'
    ) {
      const queryId = parsed.searchParams.get('v');
      if (queryId && YOUTUBE_ID_RE.test(queryId)) return queryId;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (
        parts.length >= 2 &&
        (parts[0] === 'live' ||
          parts[0] === 'embed' ||
          parts[0] === 'shorts') &&
        YOUTUBE_ID_RE.test(parts[1])
      ) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Build a privacy-enhanced YouTube embed URL for a validated 11-char ID. */
export function youtubeEmbedUrl(videoId) {
  const id = extractYouTubeVideoId(videoId);
  if (!id) return '';
  return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&rel=0&playsinline=1`;
}

/** Build the official static JPEG thumbnail URL for a validated YouTube ID. */
export function youtubeThumbnailUrl(videoId) {
  const id = extractYouTubeVideoId(videoId);
  if (!id) return '';
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}
