import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractYouTubeVideoId,
  isEmbedFeedType,
  isLiveStreamFeedType,
  normalizeFeedType,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from '../../../src/sources/cctvTypes.js';
import {
  cameraMediaBadge,
  cameraMediaKind,
  deriveCameraCategory,
  matchesCameraFilter,
} from '../../../src/sources/cctvFilters.js';
import {
  loadCustomCameras,
  normalizeCustomCamera,
  saveCustomCameras,
} from '../../../src/ui/cctvCustomPrefs.js';
import { signalFromCamera } from '../../../src/osint/signalContract.js';
import { loadWindySources, normalizeWindyWebcam } from './windy.js';
import {
  extractCatalogRows,
  loadCustomCatalogSources,
  normalizeExternalCatalogRow,
} from './customCatalog.js';
import {
  fetchSafeCustomCameraFrame,
  isPrivateIpAddress,
  parsePublicCameraUrl,
} from './customFrame.js';
import {
  isLikelyLiveWebcam,
  searchNearbyPublicCameras,
} from './nearbySearch.js';
import { loadColombiaSources } from './colombia.js';

describe('cctv/publicCameras', () => {
  it('parses YouTube Live URLs and builds safe nocookie embed and thumbnail URLs', () => {
    assert.equal(normalizeFeedType('yt'), 'youtube');
    assert.equal(normalizeFeedType('youtube-live'), 'youtube');
    assert.equal(isEmbedFeedType('youtube'), true);
    assert.equal(isLiveStreamFeedType('youtube'), true);
    assert.equal(isLiveStreamFeedType('hls'), true);
    assert.equal(isLiveStreamFeedType('image'), false);

    assert.equal(
      extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      'dQw4w9WgXcQ',
    );
    assert.equal(
      extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=10'),
      'dQw4w9WgXcQ',
    );
    assert.equal(
      extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ'),
      'dQw4w9WgXcQ',
    );
    assert.equal(
      extractYouTubeVideoId('https://evil.example/watch?v=123'),
      null,
    );
    assert.match(
      youtubeEmbedUrl('dQw4w9WgXcQ'),
      /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?/,
    );
    assert.equal(
      youtubeThumbnailUrl('dQw4w9WgXcQ'),
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    );
  });

  it('classifies camera media types, badges, categories, and applies combined filters', () => {
    const hlsCam = {
      id: 'tx-1',
      name: 'I-35 North',
      provider: 'TxDOT',
      feedType: 'hls',
    };
    const imgCam = {
      id: 'windy-1',
      name: 'Cali Skyline',
      provider: 'Windy Webcams',
      sourceKind: 'windy',
      feedType: 'image',
    };
    const ytCam = {
      id: 'custom:1',
      name: 'Volcan Galeras Live',
      provider: 'My Cameras',
      sourceKind: 'custom',
      category: 'hazard',
      feedType: 'youtube',
    };

    assert.equal(cameraMediaKind(hlsCam), 'video');
    assert.equal(cameraMediaBadge(hlsCam), 'LIVE');
    assert.equal(deriveCameraCategory(hlsCam), 'traffic');

    assert.equal(cameraMediaKind(imgCam), 'image');
    assert.equal(cameraMediaBadge(imgCam), 'IMG');
    assert.equal(deriveCameraCategory(imgCam), 'scenic');

    assert.equal(cameraMediaKind(ytCam), 'video');
    assert.equal(cameraMediaBadge(ytCam), 'YT');
    assert.equal(deriveCameraCategory(ytCam), 'hazard');

    assert.equal(matchesCameraFilter(hlsCam, { media: 'video' }), true);
    assert.equal(matchesCameraFilter(imgCam, { media: 'video' }), false);
    assert.equal(matchesCameraFilter(imgCam, { media: 'image' }), true);
    assert.equal(
      matchesCameraFilter(ytCam, { media: 'video', category: 'hazard' }),
      true,
    );
    assert.equal(matchesCameraFilter(ytCam, { provider: 'TxDOT' }), false);
  });

  it('normalizes Windy Webcams API v3 records and skips when API key is missing', async () => {
    assert.deepEqual(await loadWindySources({ apiKey: '' }), []);

    const sample = normalizeWindyWebcam({
      webcamId: 123456,
      title: 'Cali - Cristo Rey',
      status: 'active',
      location: { latitude: 3.436, longitude: -76.565, city: 'Cali' },
      images: {
        current: { preview: 'https://images-webcams.windy.com/123.jpg' },
      },
      urls: { detail: 'https://www.windy.com/webcams/123456' },
    });
    assert.equal(sample?.id, 'windy-123456');
    assert.equal(sample?.category, 'scenic');
    assert.equal(sample?.city, 'Cali');

    const loaded = await loadWindySources({
      apiKey: 'test-key',
      countries: 'CO',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          webcams: [
            {
              webcamId: 99,
              title: 'Bogota Plaza',
              status: 'active',
              location: { latitude: 4.6, longitude: -74.08, city: 'Bogota' },
              images: {
                current: { preview: 'https://images-webcams.windy.com/99.jpg' },
              },
            },
            {
              webcamId: 100,
              title: 'Offline Cam',
              status: 'inactive',
              location: { latitude: 4.6, longitude: -74.08, city: 'Bogota' },
              images: {
                current: {
                  preview: 'https://images-webcams.windy.com/100.jpg',
                },
              },
            },
          ],
        }),
      }),
    });
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, 'windy-99');
  });

  it('loads institutional JSON and GeoJSON camera catalogs (Alcaldia-style)', async () => {
    const geojson = {
      type: 'FeatureCollection',
      features: [
        {
          id: 'cali-01',
          geometry: { type: 'Point', coordinates: [-76.532, 3.4516] },
          properties: {
            name: 'Av. Sexta con 26',
            city: 'Cali',
            provider: 'Alcaldia de Cali',
            feedType: 'hls',
            url: 'https://cctv.cali.example/live/cam01.m3u8',
          },
        },
      ],
    };
    const rows = extractCatalogRows(geojson);
    assert.equal(rows.length, 1);
    const normalized = normalizeExternalCatalogRow(rows[0], 0);
    assert.equal(normalized?.id, 'extcat-cali-01');
    assert.equal(normalized?.feedType, 'hls');
    assert.equal(normalized?.lat, 3.4516);
    assert.equal(normalized?.lon, -76.532);

    const fetched = await loadCustomCatalogSources({
      catalogUrl: 'https://datos.cali.example/cameras.geojson',
      fetchImpl: async () => ({
        ok: true,
        text: async () => JSON.stringify(geojson),
      }),
    });
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0].provider, 'Alcaldia de Cali');
  });

  it('blocks private/SSRF hosts and allows valid public raster frames in customFrame', async () => {
    assert.equal(isPrivateIpAddress('127.0.0.1'), true);
    assert.equal(isPrivateIpAddress('192.168.1.20'), true);
    assert.equal(isPrivateIpAddress('169.254.169.254'), true);
    assert.equal(isPrivateIpAddress('10.0.0.5'), true);
    assert.equal(isPrivateIpAddress('8.8.8.8'), false);

    assert.equal(parsePublicCameraUrl('http://localhost/cam.jpg'), null);
    assert.equal(parsePublicCameraUrl('http://192.168.0.5/cam.jpg'), null);
    assert.ok(parsePublicCameraUrl('https://public-cams.example/cam.jpg'));

    const blockedDns = await fetchSafeCustomCameraFrame(
      'https://rebind.example/cam.jpg',
      {
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      },
    );
    assert.equal(blockedDns.ok, false);
    assert.equal(blockedDns.status, 403);

    const okFrame = await fetchSafeCustomCameraFrame(
      'https://public-cams.example/cam.jpg',
      {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'image/jpeg' }),
          arrayBuffer: async () =>
            Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]).buffer,
        }),
      },
    );
    assert.equal(okFrame.ok, true);
    assert.equal(okFrame.contentType, 'image/jpeg');
  });

  it('persists custom user cameras and adapts cameras into canonical OSINT signals', () => {
    const store = new Map();
    const fakeStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    };

    const yt = normalizeCustomCamera({
      feedType: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      name: 'Cali Centro Live',
      city: 'Cali',
      lat: 3.4516,
      lon: -76.532,
    });
    assert.ok(yt?.id.startsWith('custom:'));
    assert.equal(yt?.feedType, 'youtube');
    assert.equal(yt?.youtubeId, 'dQw4w9WgXcQ');

    saveCustomCameras([yt], fakeStorage);
    const loaded = loadCustomCameras(fakeStorage);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].name, 'Cali Centro Live');

    const sig = signalFromCamera(loaded[0]);
    assert.equal(sig?.kind, 'camera');
    assert.equal(sig?.layerId, 'cctv');
    assert.equal(sig?.region, 'Cali');
    assert.equal(sig?.lat, 3.4516);
  });

  it('searches nearby Windy and geo-tagged YouTube Live cameras on demand', async () => {
    const noKeys = await searchNearbyPublicCameras(
      { lat: 3.4516, lon: -76.532, radiusKm: 50 },
      { windyApiKey: '', youtubeApiKey: '', bypassCache: true },
    );
    assert.equal(noKeys.ok, true);
    assert.deepEqual(noKeys.configured, { windy: false, youtube: false });
    assert.equal(noKeys.cameras.length, 0);

    const found = await searchNearbyPublicCameras(
      { lat: 3.4516, lon: -76.532, radiusKm: 80 },
      {
        windyApiKey: 'w-key',
        youtubeApiKey: 'y-key',
        bypassCache: true,
        fetchImpl: async (url) => {
          if (String(url).includes('api.windy.com')) {
            return {
              ok: true,
              json: async () => ({
                webcams: [
                  {
                    webcamId: 501,
                    title: 'Cali Sur',
                    status: 'active',
                    location: {
                      latitude: 3.4,
                      longitude: -76.54,
                      city: 'Cali',
                    },
                    images: {
                      current: {
                        preview: 'https://images-webcams.windy.com/501.jpg',
                      },
                    },
                  },
                ],
              }),
            };
          }
          if (String(url).includes('/youtube/v3/search')) {
            return {
              ok: true,
              json: async () => ({
                items: [
                  {
                    id: { videoId: 'dQw4w9WgXcQ' },
                    snippet: {
                      title: 'Cali Live Cam',
                      channelTitle: 'Cali Cam',
                    },
                  },
                ],
              }),
            };
          }
          return {
            ok: true,
            json: async () => ({
              items: [
                {
                  id: 'dQw4w9WgXcQ',
                  recordingDetails: {
                    location: { latitude: 3.4516, longitude: -76.532 },
                    locationDescription: 'Cali, Colombia',
                  },
                },
              ],
            }),
          };
        },
      },
    );
    assert.equal(found.ok, true);
    assert.deepEqual(found.counts, { windy: 1, youtube: 1 });
    assert.equal(found.cameras.length, 2);
    assert.equal(found.cameras[1].feedType, 'youtube');
    assert.equal(found.cameras[1].city, 'Cali, Colombia');

    // Surfaces real API errors (e.g. HTTP 403 disabled YouTube API)
    const errRes = await searchNearbyPublicCameras(
      { lat: 3.4516, lon: -76.532, radiusKm: 50 },
      {
        windyApiKey: '',
        youtubeApiKey: 'bad-key',
        bypassCache: true,
        fetchImpl: async () => ({
          ok: false,
          status: 403,
          json: async () => ({
            error: { message: 'YouTube Data API v3 has not been used' },
          }),
        }),
      },
    );
    assert.equal(errRes.ok, true);
    assert.match(errRes.errors.youtube || '', /YouTube HTTP 403/);
  });

  it('filters out gaming, music loops, and pre-recorded drone tours from YouTube Live results', () => {
    assert.equal(
      isLikelyLiveWebcam({
        snippet: {
          title: 'Miami Beach Live Webcam - Ocean Drive',
          channelTitle: 'EarthCam',
          categoryId: '19',
        },
        liveStreamingDetails: { actualStartTime: '2026-12-01T00:00:00Z' },
      }),
      true,
    );
    assert.equal(
      isLikelyLiveWebcam({
        snippet: {
          title: 'Playing GTA V in Miami Beach Live',
          channelTitle: 'MiamiGamer',
          categoryId: '20',
        },
        liveStreamingDetails: { actualStartTime: '2026-12-08T10:00:00Z' },
      }),
      false,
    );
    assert.equal(
      isLikelyLiveWebcam({
        snippet: {
          title: 'Miami 4K Drone Footage Relaxing Skyline 24/7',
          channelTitle: 'Relax World',
          categoryId: '19',
        },
        liveStreamingDetails: { actualStartTime: '2026-12-08T10:00:00Z' },
      }),
      false,
    );
    assert.equal(
      isLikelyLiveWebcam({
        snippet: {
          title: 'Lo-Fi Radio Miami Vibes 24/7',
          channelTitle: 'Chill Beats',
          categoryId: '10',
        },
        liveStreamingDetails: { actualStartTime: '2026-12-08T10:00:00Z' },
      }),
      false,
    );
    assert.equal(
      isLikelyLiveWebcam({
        snippet: {
          title: 'Miami Port Live Cam',
          channelTitle: 'PortCam',
          categoryId: '19',
        },
        liveStreamingDetails: {
          actualStartTime: '2026-12-08T10:00:00Z',
          actualEndTime: '2026-12-08T12:00:00Z',
        },
      }),
      false,
    );
  });

  it('loads the native Colombia public cameras pack (SGC + SIATA) and respects disabledPacks filter', () => {
    const cams = loadColombiaSources();
    assert.ok(
      cams.length >= 20,
      'should load all verified SGC + SIATA cameras',
    );
    assert.ok(cams.some((c) => c.provider === 'SGC Volcanes'));
    assert.ok(cams.some((c) => c.provider === 'SIATA Medellín'));
    assert.deepEqual(loadColombiaSources({ sourceRoot: '/nonexistent' }), []);

    const coCam = { ...cams[0], pack: 'colombia' };
    const usCam = { id: 'tx-1', provider: 'TxDOT', pack: 'txdot' };
    assert.equal(
      matchesCameraFilter(coCam, { disabledPacks: ['txdot'] }),
      true,
    );
    assert.equal(
      matchesCameraFilter(usCam, { disabledPacks: ['txdot'] }),
      false,
    );
  });
});
