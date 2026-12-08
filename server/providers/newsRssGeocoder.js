/**
 * @module server/providers/newsRssGeocoder
 * @description Offline text geocoder for Spanish/Latin-American news feeds.
 * Uses Colombia's DANE DIVIPOLA catalog (`public/data/colombia-divipola.json`)
 * plus a compact international gazetteer, guarding against ambiguous common
 * Spanish nouns so news markers land accurately on the globe.
 */

import fs from 'node:fs';
import path from 'node:path';
import { normalizeSearchText } from '../../src/osint/signalContract.js';

const DEFAULT_DIVIPOLA_PATH = path.resolve(
  process.cwd(),
  'public/data/colombia-divipola.json',
);

// Municipality names that are also common Spanish words/surnames and must only
// match when their department is also mentioned in the text.
const AMBIGUOUS_NAMES = new Set([
  'paz',
  'la paz',
  'union',
  'la union',
  'palma',
  'la palma',
  'prado',
  'flores',
  'libertad',
  'concordia',
  'progreso',
  'esperanza',
  'la esperanza',
  'victoria',
  'la victoria',
  'rosario',
  'el rosario',
  'socorro',
  'pilar',
  'carmen',
  'el carmen',
  'belen',
  'cruz',
  'la cruz',
  'florida',
  'morales',
  'rojas',
  'sucre',
  'bolivar',
  'cordoba',
  'santander',
  'narino',
  'caldas',
  'cesar',
  'magdalena',
  'colombia',
  'venecia',
  'granada',
  'sevilla',
  'palestina',
  'salamanca',
  'valencia',
  'trinidad',
  'retiro',
  'el retiro',
  'recreo',
  'paraiso',
  'armenia',
  'puerto rico',
  'sierra',
  'la sierra',
  'mesa',
  'la mesa',
  'vega',
  'la vega',
  'plata',
  'la plata',
  'dorada',
  'estrella',
  'la estrella',
  'ceja',
  'la ceja',
  'gloria',
  'la gloria',
  'jagua',
  'primavera',
  'la primavera',
  'salina',
  'campoalegre',
  'tambo',
  'el tambo',
  'banco',
  'el banco',
  'paso',
  'el paso',
  'peñol',
  'penol',
  'playon',
  'hato',
  'pueblo nuevo',
  'san jose',
  'san juan',
  'san carlos',
  'san luis',
  'san marcos',
  'san martin',
  'san miguel',
  'san pablo',
  'san pedro',
  'san rafael',
  'san roque',
  'san vicente',
  'santa ana',
  'santa barbara',
  'santa isabel',
  'santa lucia',
  'santa maria',
  'santa rosa',
  'santo domingo',
]);

// High-confidence Colombian major cities & regions (checked before general scan).
const MAJOR_COLOMBIA_PLACES = [
  { key: 'bogota', lat: 4.64925, lon: -74.10699, region: 'Bogotá, D.C.' },
  {
    key: 'medellin',
    lat: 6.2442,
    lon: -75.5812,
    region: 'Medellín, Antioquia',
  },
  { key: 'cali', lat: 3.4516, lon: -76.532, region: 'Cali, Valle del Cauca' },
  {
    key: 'barranquilla',
    lat: 10.9685,
    lon: -74.7813,
    region: 'Barranquilla, Atlántico',
  },
  {
    key: 'cartagena',
    lat: 10.391,
    lon: -75.4794,
    region: 'Cartagena, Bolívar',
  },
  {
    key: 'bucaramanga',
    lat: 7.1193,
    lon: -73.1227,
    region: 'Bucaramanga, Santander',
  },
  {
    key: 'cucuta',
    lat: 7.8891,
    lon: -72.4967,
    region: 'Cúcuta, Norte de Santander',
  },
  { key: 'pereira', lat: 4.8133, lon: -75.6961, region: 'Pereira, Risaralda' },
  {
    key: 'santa marta',
    lat: 11.2408,
    lon: -74.199,
    region: 'Santa Marta, Magdalena',
  },
  { key: 'ibague', lat: 4.4389, lon: -75.2322, region: 'Ibagué, Tolima' },
  { key: 'manizales', lat: 5.0703, lon: -75.5138, region: 'Manizales, Caldas' },
  {
    key: 'villavicencio',
    lat: 4.142,
    lon: -73.6266,
    region: 'Villavicencio, Meta',
  },
  { key: 'pasto', lat: 1.2136, lon: -77.2811, region: 'Pasto, Nariño' },
  { key: 'monteria', lat: 8.7479, lon: -75.8814, region: 'Montería, Córdoba' },
  { key: 'neiva', lat: 2.9273, lon: -75.2819, region: 'Neiva, Huila' },
  { key: 'popayan', lat: 2.4448, lon: -76.6147, region: 'Popayán, Cauca' },
  {
    key: 'valledupar',
    lat: 10.4631,
    lon: -73.2532,
    region: 'Valledupar, Cesar',
  },
  { key: 'sincelejo', lat: 9.3047, lon: -75.3978, region: 'Sincelejo, Sucre' },
  { key: 'tunja', lat: 5.5353, lon: -73.3678, region: 'Tunja, Boyacá' },
  {
    key: 'riohacha',
    lat: 11.5444,
    lon: -72.9072,
    region: 'Riohacha, La Guajira',
  },
  { key: 'quibdo', lat: 5.6947, lon: -76.6611, region: 'Quibdó, Chocó' },
  {
    key: 'florencia',
    lat: 1.6144,
    lon: -75.6062,
    region: 'Florencia, Caquetá',
  },
  { key: 'yopal', lat: 5.3378, lon: -72.3959, region: 'Yopal, Casanare' },
  { key: 'arauca', lat: 7.0847, lon: -70.7591, region: 'Arauca, Arauca' },
  { key: 'mocoa', lat: 1.1528, lon: -76.652, region: 'Mocoa, Putumayo' },
  { key: 'leticia', lat: -4.2153, lon: -69.9406, region: 'Leticia, Amazonas' },
  {
    key: 'buenaventura',
    lat: 3.8801,
    lon: -77.0312,
    region: 'Buenaventura, Valle del Cauca',
  },
  { key: 'tumaco', lat: 1.8067, lon: -78.7647, region: 'Tumaco, Nariño' },
  {
    key: 'catatumbo',
    lat: 8.65,
    lon: -72.95,
    region: 'Catatumbo, Norte de Santander',
  },
  { key: 'uraba', lat: 7.88, lon: -76.63, region: 'Urabá, Antioquia' },
  {
    key: 'palmira',
    lat: 3.5394,
    lon: -76.3036,
    region: 'Palmira, Valle del Cauca',
  },
  {
    key: 'jamundi',
    lat: 3.2607,
    lon: -76.535,
    region: 'Jamundí, Valle del Cauca',
  },
  {
    key: 'yumbo',
    lat: 3.5823,
    lon: -76.4915,
    region: 'Yumbo, Valle del Cauca',
  },
  {
    key: 'tulua',
    lat: 4.0847,
    lon: -76.1954,
    region: 'Tuluá, Valle del Cauca',
  },
  { key: 'buga', lat: 3.9009, lon: -76.2978, region: 'Buga, Valle del Cauca' },
  { key: 'soacha', lat: 4.5794, lon: -74.2168, region: 'Soacha, Cundinamarca' },
  { key: 'bello', lat: 6.3373, lon: -75.5579, region: 'Bello, Antioquia' },
  {
    key: 'envigado',
    lat: 6.1759,
    lon: -75.5917,
    region: 'Envigado, Antioquia',
  },
  { key: 'itagui', lat: 6.1846, lon: -75.5991, region: 'Itagüí, Antioquia' },
  {
    key: 'barrancabermeja',
    lat: 7.0653,
    lon: -73.8547,
    region: 'Barrancabermeja, Santander',
  },
  { key: 'apartado', lat: 7.883, lon: -76.6259, region: 'Apartadó, Antioquia' },
  {
    key: 'magdalena medio',
    lat: 7.05,
    lon: -73.85,
    region: 'Magdalena Medio, Colombia',
  },
];

const GLOBAL_FALLBACK_PLACES = [
  { key: 'caracas', lat: 10.4806, lon: -66.9036, region: 'Caracas, Venezuela' },
  { key: 'venezuela', lat: 6.4238, lon: -66.5897, region: 'Venezuela' },
  { key: 'quito', lat: -0.1807, lon: -78.4678, region: 'Quito, Ecuador' },
  {
    key: 'guayaquil',
    lat: -2.1894,
    lon: -79.8891,
    region: 'Guayaquil, Ecuador',
  },
  { key: 'ecuador', lat: -1.8312, lon: -78.1834, region: 'Ecuador' },
  { key: 'lima', lat: -12.0464, lon: -77.0428, region: 'Lima, Perú' },
  { key: 'peru', lat: -9.19, lon: -75.0152, region: 'Perú' },
  {
    key: 'ciudad de mexico',
    lat: 19.4326,
    lon: -99.1332,
    region: 'Ciudad de México, México',
  },
  { key: 'mexico', lat: 23.6345, lon: -102.5528, region: 'México' },
  {
    key: 'buenos aires',
    lat: -34.6037,
    lon: -58.3816,
    region: 'Buenos Aires, Argentina',
  },
  { key: 'argentina', lat: -38.4161, lon: -63.6167, region: 'Argentina' },
  {
    key: 'santiago de chile',
    lat: -33.4489,
    lon: -70.6693,
    region: 'Santiago, Chile',
  },
  { key: 'chile', lat: -35.6751, lon: -71.543, region: 'Chile' },
  { key: 'brasilia', lat: -15.7975, lon: -47.8919, region: 'Brasilia, Brasil' },
  {
    key: 'sao paulo',
    lat: -23.5505,
    lon: -46.6333,
    region: 'São Paulo, Brasil',
  },
  { key: 'brasil', lat: -14.235, lon: -51.9253, region: 'Brasil' },
  { key: 'panama', lat: 8.9824, lon: -79.5199, region: 'Panamá' },
  {
    key: 'washington',
    lat: 38.9072,
    lon: -77.0369,
    region: 'Washington, EE. UU.',
  },
  {
    key: 'nueva york',
    lat: 40.7128,
    lon: -74.006,
    region: 'Nueva York, EE. UU.',
  },
  {
    key: 'estados unidos',
    lat: 39.8283,
    lon: -98.5795,
    region: 'Estados Unidos',
  },
  { key: 'ucrania', lat: 48.3794, lon: 31.1656, region: 'Ucrania' },
  { key: 'gaza', lat: 31.5017, lon: 34.4668, region: 'Gaza' },
  { key: 'israel', lat: 31.0461, lon: 34.8516, region: 'Israel' },
  { key: 'iran', lat: 32.4279, lon: 53.688, region: 'Irán' },
  { key: 'china', lat: 35.8617, lon: 104.1954, region: 'China' },
  { key: 'rusia', lat: 61.524, lon: 105.3188, region: 'Rusia' },
  { key: 'espana', lat: 40.4168, lon: -3.7038, region: 'España' },
  { key: 'madrid', lat: 40.4168, lon: -3.7038, region: 'Madrid, España' },
];

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWordRegex(key) {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegex(key)}(?:$|[^a-z0-9])`, 'i');
}

function loadDivipolaIndex(filePath = DEFAULT_DIVIPOLA_PATH) {
  const municipalities = [];
  const departments = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const byCode = raw?.byCode || {};
    for (const entry of Object.values(byCode)) {
      const lat = Number(entry?.lat);
      const lon = Number(entry?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const muniName = String(entry.municipio || '').trim();
      const deptName = String(entry.departamento || '').trim();
      const muniKey = normalizeSearchText(
        muniName.replace(/,\s*d\.?c\.?$/i, '').replace(/\s*\([^)]*\)/g, ''),
      );
      const deptKey = normalizeSearchText(
        deptName.replace(/,\s*d\.?c\.?$/i, ''),
      );
      if (muniKey.length >= 5) {
        municipalities.push({
          key: muniKey,
          deptKey,
          ambiguous: AMBIGUOUS_NAMES.has(muniKey),
          lat,
          lon,
          region:
            deptName && deptKey !== muniKey
              ? `${muniName}, ${deptName}`
              : muniName,
          regex: buildWordRegex(muniKey),
        });
      }
      if (deptKey.length >= 4) {
        let bucket = departments.get(deptKey);
        if (!bucket) {
          bucket = {
            key: deptKey,
            label: deptName,
            sumLat: 0,
            sumLon: 0,
            count: 0,
            regex: buildWordRegex(deptKey),
          };
          departments.set(deptKey, bucket);
        }
        bucket.sumLat += lat;
        bucket.sumLon += lon;
        bucket.count += 1;
      }
    }
  } catch {
    // Offline file absent in minimal test environments: fall back to curated cities.
  }
  // Longer municipality names first so "San Vicente del Caguán" beats shorter prefixes.
  municipalities.sort((a, b) => b.key.length - a.key.length);
  const deptList = [...departments.values()]
    .filter(
      (d) =>
        !AMBIGUOUS_NAMES.has(d.key) ||
        d.key === 'sucre' ||
        d.key === 'bolivar' ||
        d.key === 'cordoba' ||
        d.key === 'santander' ||
        d.key === 'narino' ||
        d.key === 'caldas' ||
        d.key === 'cesar' ||
        d.key === 'magdalena',
    )
    .map((d) => ({
      key: d.key,
      lat: Number((d.sumLat / d.count).toFixed(5)),
      lon: Number((d.sumLon / d.count).toFixed(5)),
      region: `${d.label}, Colombia`,
      regex: d.regex,
    }))
    .sort((a, b) => b.key.length - a.key.length);

  return {
    majorColombia: MAJOR_COLOMBIA_PLACES.map((p) => ({
      ...p,
      regex: buildWordRegex(p.key),
    })),
    municipalities,
    departments: deptList,
    globalPlaces: GLOBAL_FALLBACK_PLACES.map((p) => ({
      ...p,
      regex: buildWordRegex(p.key),
    })),
  };
}

let cachedIndex = null;

/** Create or reuse the offline news geocoder. */
export function createNewsRssGeocoder({
  divipolaPath = DEFAULT_DIVIPOLA_PATH,
} = {}) {
  const index =
    divipolaPath === DEFAULT_DIVIPOLA_PATH
      ? (cachedIndex ??= loadDivipolaIndex(divipolaPath))
      : loadDivipolaIndex(divipolaPath);

  function geocodeText(title, summary = '') {
    const titleNorm = normalizeSearchText(title);
    const fullNorm = normalizeSearchText(`${title} ${summary}`);
    if (!fullNorm) return null;

    // 1. High-confidence Colombian major cities/regions (headline first, then summary).
    for (const scope of [titleNorm, fullNorm]) {
      for (const place of index.majorColombia) {
        if (place.regex.test(scope)) {
          return { lat: place.lat, lon: place.lon, region: place.region };
        }
      }
    }

    // 2. Specific DIVIPOLA municipalities (unambiguous, or paired with their department).
    for (const scope of [titleNorm, fullNorm]) {
      for (const muni of index.municipalities) {
        if (!muni.regex.test(scope)) continue;
        if (
          muni.ambiguous &&
          (!muni.deptKey || !fullNorm.includes(muni.deptKey))
        )
          continue;
        return { lat: muni.lat, lon: muni.lon, region: muni.region };
      }
    }

    // 3. Colombian departments.
    for (const scope of [titleNorm, fullNorm]) {
      for (const dept of index.departments) {
        if (dept.regex.test(scope)) {
          return { lat: dept.lat, lon: dept.lon, region: dept.region };
        }
      }
    }

    // 4. International / LatAm fallback cities & countries.
    for (const scope of [titleNorm, fullNorm]) {
      for (const place of index.globalPlaces) {
        if (place.regex.test(scope)) {
          return { lat: place.lat, lon: place.lon, region: place.region };
        }
      }
    }

    return null;
  }

  return { geocodeText };
}
