import { nameKeys } from './labelNames.js';
import {
  hexAlpha,
  hexLuminance,
  mixHex,
  normalizeOsmCustomStyle,
} from './osmCustomStyle.js';

/**
 * @module maps/osmCustomTilePainter
 * @description Paints one decoded OpenFreeMap vector tile onto a 2D canvas
 * using the user's OSM 2 palette and detail settings (defaulting to an
 * OpenAQ-inspired clean light theme). Supports Retina 512px output for 256px
 * logical Cesium tiles and overzooming past z=14 cleanly.
 */

const ROAD_CLASSES_BY_DETAIL = Object.freeze({
  minimal: new Set(['motorway', 'trunk', 'primary']),
  medium: new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']),
  full: new Set([
    'motorway',
    'trunk',
    'primary',
    'secondary',
    'tertiary',
    'minor',
    'service',
    'path',
    'track',
    'rail',
  ]),
});

// Cartographic widths in logical 256px tile units at zooms 9, 13, and 16.
const ROAD_SPECS = Object.freeze([
  {
    id: 'rail',
    classes: ['rail'],
    minZoom: 12,
    widths: [0, 0.45, 0.9],
    dashed: true,
  },
  {
    id: 'path',
    classes: ['path', 'track'],
    minZoom: 15,
    widths: [0, 0.25, 0.65],
  },
  {
    id: 'service',
    classes: ['service'],
    minZoom: 14,
    widths: [0, 0.45, 1.15],
    casing: 0.35,
  },
  {
    id: 'minor',
    classes: ['minor'],
    minZoom: 12,
    widths: [0.22, 0.65, 2.1],
    casing: 0.48,
  },
  {
    id: 'tertiary',
    classes: ['tertiary'],
    minZoom: 11,
    widths: [0.35, 0.95, 2.7],
    casing: 0.58,
  },
  {
    id: 'secondary',
    classes: ['secondary'],
    minZoom: 9,
    widths: [0.48, 1.35, 3.3],
    casing: 0.68,
  },
  {
    id: 'primary',
    classes: ['primary', 'trunk'],
    minZoom: 6,
    widths: [0.68, 1.85, 4.1],
    casing: 0.85,
    major: true,
  },
  {
    id: 'motorway',
    classes: ['motorway'],
    minZoom: 4,
    widths: [0.85, 2.25, 4.8],
    casing: 0.95,
    major: true,
  },
]);

function widthAtZoom(stops, zoom, scale) {
  if (zoom <= 9) return stops[0] * scale;
  if (zoom >= 16) return stops[2] * scale;
  const t = zoom < 13 ? (zoom - 9) / 4 : (zoom - 13) / 3;
  const from = zoom < 13 ? stops[0] : stops[1];
  const to = zoom < 13 ? stops[1] : stops[2];
  return (from + (to - from) * t) * scale;
}

function localizedName(properties, keys) {
  if (!properties) return '';
  for (const key of keys) {
    const value = properties[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function strokeFeatureParts(ctx, parts, factor, left, top, close) {
  ctx.beginPath();
  for (const part of parts) {
    ctx.moveTo(part[0] * factor - left, part[1] * factor - top);
    for (let i = 2; i < part.length; i += 2) {
      ctx.lineTo(part[i] * factor - left, part[i + 1] * factor - top);
    }
    if (close) ctx.closePath();
  }
}

function drawPolygonLayer(
  ctx,
  features,
  factor,
  left,
  top,
  { classes, fill, stroke, strokeWidth = 1 },
) {
  if (!features?.length) return;
  ctx.save();
  ctx.fillStyle = fill;
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = strokeWidth;
  }
  for (const feature of features) {
    if (feature.type !== 3) continue;
    if (classes && !classes.includes(feature.properties?.class)) continue;
    strokeFeatureParts(ctx, feature.parts, factor, left, top, true);
    ctx.fill('evenodd');
    if (stroke) ctx.stroke();
  }
  ctx.restore();
}

function drawLineLayer(
  ctx,
  features,
  factor,
  left,
  top,
  { classes, color, width, dashed = false, fadeTunnel = false, filter = null },
) {
  if (!features?.length || width <= 0) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (dashed) ctx.setLineDash([4 * width, 3 * width]);
  for (const feature of features) {
    if (feature.type !== 2) continue;
    if (classes && !classes.includes(feature.properties?.class)) continue;
    if (filter && !filter(feature)) continue;
    if (fadeTunnel)
      ctx.globalAlpha = feature.properties?.brunnel === 'tunnel' ? 0.35 : 1;
    strokeFeatureParts(ctx, feature.parts, factor, left, top, false);
    ctx.stroke();
  }
  ctx.restore();
}

function boxesOverlap(a, b) {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

function wrapText(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) {
      line = word;
    } else if (line.length + 1 + word.length <= maxChars) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
      if (lines.length === 2) break;
    }
  }
  if (line && lines.length < 3) lines.push(line);
  return lines;
}

function placeStyleFor(cls, level, scale) {
  if (cls === 'country' && level >= 2 && level <= 6)
    return {
      size: 9.5 * scale,
      weight: 600,
      upper: true,
      primary: true,
      priority: 1,
      maxChars: 18,
    };
  if (cls === 'state' && level >= 4 && level <= 8)
    return {
      size: 8.5 * scale,
      weight: 600,
      upper: true,
      primary: false,
      priority: 2,
      maxChars: 18,
    };
  if (cls === 'city' && level >= 4 && level <= 14)
    return {
      size: 11 * scale,
      weight: 600,
      upper: false,
      primary: true,
      priority: 3,
      maxChars: 20,
    };
  if (cls === 'town' && level >= 9 && level <= 14)
    return {
      size: 9 * scale,
      weight: 600,
      upper: false,
      primary: true,
      priority: 4,
      maxChars: 18,
    };
  if (
    (cls === 'suburb' || cls === 'quarter' || cls === 'neighbourhood') &&
    level >= 11
  )
    return {
      size: 7.4 * scale,
      weight: 600,
      upper: true,
      primary: false,
      priority: 5,
      maxChars: 15,
    };
  if (cls === 'village' && level >= 11)
    return {
      size: 7.5 * scale,
      weight: 500,
      upper: false,
      primary: false,
      priority: 6,
      maxChars: 16,
    };
  return null;
}

const MAJOR_POI_CLASSES = new Set([
  'park',
  'hospital',
  'college',
  'university',
  'stadium',
  'attraction',
  'museum',
  'monument',
  'railway',
  'bus',
  'aerodrome',
  'zoo',
  'theme_park',
  'library',
  'town_hall',
]);

function poiAccentColor(cls, colors, isDark) {
  if (cls === 'park' || cls === 'garden' || cls === 'cemetery' || cls === 'zoo')
    return mixHex(colors.label, isDark ? '#7fd69a' : '#3d7c54', 0.55);
  if (cls === 'hospital' || cls === 'clinic' || cls === 'pharmacy')
    return mixHex(colors.label, isDark ? '#f28b82' : '#b84a4a', 0.55);
  return mixHex(colors.label, colors.land, 0.08);
}

function paintTileLabels(
  ctx,
  layers,
  {
    factor,
    left,
    top,
    size,
    level,
    scale,
    colors,
    isDark,
    locale,
    roadDetail,
    showLabels,
    showPois,
  },
) {
  const keys = nameKeys(locale || 'es');
  const placed = [];
  const margin = 4 * scale;
  const haloColor = hexAlpha(colors.land, isDark ? 0.88 : 0.94);
  const primaryLabelColor = mixHex(
    colors.label,
    isDark ? '#ffffff' : '#1b2024',
    isDark ? 0.3 : 0.42,
  );

  // 1. Place names (cities prominent dark gray, neighborhoods crisp uppercase gray).
  const placeCandidates = [];
  if (showLabels) {
    for (const feature of layers.place || []) {
      if (feature.type !== 1 || !feature.parts?.length) continue;
      const cls = feature.properties?.class;
      const spec = placeStyleFor(cls, level, scale);
      if (!spec) continue;
      const text = localizedName(feature.properties, keys);
      if (!text) continue;
      const px = feature.parts[0][0] * factor - left;
      const py = feature.parts[0][1] * factor - top;
      if (
        px < margin ||
        px > size - margin ||
        py < margin ||
        py > size - margin
      )
        continue;
      const rank = Number(feature.properties?.rank ?? 99);
      placeCandidates.push({ text, px, py, spec, rank });
    }
    placeCandidates.sort(
      (a, b) => a.spec.priority - b.spec.priority || a.rank - b.rank,
    );
  }

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const seenNames = new Set();

  for (const item of placeCandidates) {
    const labelText = item.spec.upper ? item.text.toUpperCase() : item.text;
    if (seenNames.has(labelText)) continue;
    ctx.font = `${item.spec.weight} ${item.spec.size}px Inter, system-ui, sans-serif`;
    const lines = wrapText(labelText, item.spec.maxChars);
    const lineHeight = item.spec.size * 1.16;
    const width = Math.max(...lines.map((line) => ctx.measureText(line).width));
    const height = lines.length * lineHeight;
    const padX = 2.5 * scale;
    const padY = 1.8 * scale;
    const box = {
      x1: item.px - width / 2 - padX,
      y1: item.py - height / 2 - padY,
      x2: item.px + width / 2 + padX,
      y2: item.py + height / 2 + padY,
    };
    if (
      box.x1 < margin ||
      box.x2 > size - margin ||
      box.y1 < margin ||
      box.y2 > size - margin
    )
      continue;
    if (placed.some((other) => boxesOverlap(box, other))) continue;
    placed.push(box);
    seenNames.add(labelText);

    ctx.lineWidth = 2.2 * scale;
    ctx.strokeStyle = haloColor;
    ctx.fillStyle = item.spec.primary ? primaryLabelColor : colors.label;
    const startY = item.py - ((lines.length - 1) * lineHeight) / 2;
    for (let i = 0; i < lines.length; i++) {
      const y = startY + i * lineHeight;
      ctx.strokeText(lines[i], item.px, y);
      ctx.fillText(lines[i], item.px, y);
    }
  }

  // 2. Points of interest (landmarks, parks, hospitals, universities, stations).
  if (showPois && level >= 12) {
    const poiCandidates = [];
    for (const feature of layers.poi || []) {
      if (feature.type !== 1 || !feature.parts?.length) continue;
      const cls = String(feature.properties?.class || '');
      const rank = Number(feature.properties?.rank ?? 999);
      if (level < 14 && !MAJOR_POI_CLASSES.has(cls) && rank > 15) continue;
      const text = localizedName(feature.properties, keys);
      if (!text) continue;
      const px = feature.parts[0][0] * factor - left;
      const py = feature.parts[0][1] * factor - top;
      if (
        px < margin * 2 ||
        px > size - margin * 2 ||
        py < margin * 2 ||
        py > size - margin * 2
      )
        continue;
      poiCandidates.push({ text, cls, px, py, rank });
    }
    poiCandidates.sort((a, b) => a.rank - b.rank);

    const poiSize = (level >= 15 ? 7.2 : 6.6) * scale;
    ctx.font = `500 ${poiSize}px Inter, system-ui, sans-serif`;
    const dotRadius = 1.8 * scale;
    const seenPois = new Set();

    for (const item of poiCandidates) {
      if (seenPois.has(item.text)) continue;
      const lines = wrapText(item.text, 18);
      const lineHeight = poiSize * 1.15;
      const width = Math.max(
        ...lines.map((line) => ctx.measureText(line).width),
      );
      const height = lines.length * lineHeight;
      const textTopY = item.py + dotRadius + 2.5 * scale;
      const box = {
        x1: item.px - width / 2 - 2.5 * scale,
        y1: item.py - dotRadius - 2 * scale,
        x2: item.px + width / 2 + 2.5 * scale,
        y2: textTopY + height + 2 * scale,
      };
      if (
        box.x1 < margin ||
        box.x2 > size - margin ||
        box.y1 < margin ||
        box.y2 > size - margin
      )
        continue;
      if (placed.some((other) => boxesOverlap(box, other))) continue;
      placed.push(box);
      seenPois.add(item.text);

      const accent = poiAccentColor(item.cls, colors, isDark);
      ctx.beginPath();
      ctx.arc(item.px, item.py, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.lineWidth = 1.0 * scale;
      ctx.strokeStyle = haloColor;
      ctx.stroke();

      ctx.lineWidth = 2.0 * scale;
      ctx.strokeStyle = haloColor;
      ctx.fillStyle = accent;
      for (let i = 0; i < lines.length; i++) {
        const y = textTopY + lineHeight * (i + 0.5);
        ctx.strokeText(lines[i], item.px, y);
        ctx.fillText(lines[i], item.px, y);
      }
    }
  }

  // 3. Street labels (major roads from z >= 12, local streets from z >= 14).
  if (showLabels && level >= 12 && roadDetail !== 'minimal') {
    const streetFontSize = 6.7 * scale;
    ctx.font = `500 ${streetFontSize}px Inter, system-ui, sans-serif`;
    const roadNamesSeen = new Set();
    const majorOnly = level < 14;
    for (const feature of layers.transportation_name || []) {
      if (feature.type !== 2 || !feature.parts?.length) continue;
      const cls = feature.properties?.class;
      if (
        majorOnly &&
        cls !== 'motorway' &&
        cls !== 'trunk' &&
        cls !== 'primary' &&
        cls !== 'secondary'
      )
        continue;
      if (roadDetail === 'medium' && (cls === 'minor' || cls === 'service'))
        continue;
      const text = localizedName(feature.properties, keys);
      if (!text || roadNamesSeen.has(text)) continue;

      let best = null;
      for (const part of feature.parts) {
        for (let i = 0; i + 3 < part.length; i += 2) {
          const x1 = part[i] * factor - left;
          const y1 = part[i + 1] * factor - top;
          const x2 = part[i + 2] * factor - left;
          const y2 = part[i + 3] * factor - top;
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2;
          if (
            mx < margin * 3 ||
            mx > size - margin * 3 ||
            my < margin * 3 ||
            my > size - margin * 3
          )
            continue;
          const len = Math.hypot(x2 - x1, y2 - y1);
          if (!best || len > best.len) best = { x1, y1, x2, y2, mx, my, len };
        }
      }
      if (!best) continue;
      const textWidth = ctx.measureText(text).width;
      if (best.len < textWidth * 0.55) continue;
      const box = {
        x1: best.mx - textWidth / 2 - 3 * scale,
        y1: best.my - streetFontSize,
        x2: best.mx + textWidth / 2 + 3 * scale,
        y2: best.my + streetFontSize,
      };
      if (placed.some((other) => boxesOverlap(box, other))) continue;
      let angle = Math.atan2(best.y2 - best.y1, best.x2 - best.x1);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      placed.push(box);
      roadNamesSeen.add(text);

      ctx.save();
      ctx.translate(best.mx, best.my);
      ctx.rotate(angle);
      ctx.lineWidth = 2.0 * scale;
      ctx.strokeStyle = haloColor;
      ctx.fillStyle = mixHex(colors.label, colors.land, 0.12);
      ctx.strokeText(text, 0, 0);
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}

/**
 * Paint one map tile onto `canvas` from a decoded OpenFreeMap tile payload.
 * When `tileData` is null (e.g., empty land tile), fills the land background.
 */
export function paintOsmCustomTile(
  canvas,
  tileData,
  { x, y, level, sourceZoom = Math.min(level, 14) },
  rawStyle,
  locale = 'es',
) {
  const style = normalizeOsmCustomStyle(rawStyle);
  const { colors } = style;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const size = canvas.width;
  const scale = size / 256;
  const isDark = hexLuminance(colors.land) < 0.45;

  // 1. Base land fill.
  ctx.fillStyle = colors.land;
  ctx.fillRect(0, 0, size, size);

  if (!tileData?.layers) return canvas;

  const depth = Math.max(0, level - sourceZoom);
  const span = 2 ** depth;
  const factor = (span * size) / (tileData.extent || 1024);
  const left = (x % span) * size;
  const top = (y % span) * size;
  const layers = tileData.layers;

  // 2. Subtle urban/built-up zones so urban fabric separates softly from hills.
  const urbanTint = mixHex(colors.land, colors.building, isDark ? 0.35 : 0.42);
  drawPolygonLayer(ctx, layers.landuse, factor, left, top, {
    classes: [
      'residential',
      'commercial',
      'industrial',
      'retail',
      'hospital',
      'school',
      'railway',
    ],
    fill: urbanTint,
  });

  // 3. Parks, greenery, and wood accents.
  if (style.showParks) {
    const deepPark = mixHex(
      colors.park,
      isDark ? '#2d6e4e' : '#7cc896',
      isDark ? 0.25 : 0.22,
    );
    drawPolygonLayer(ctx, layers.landcover, factor, left, top, {
      classes: ['grass', 'wetland'],
      fill: colors.park,
    });
    drawPolygonLayer(ctx, layers.landcover, factor, left, top, {
      classes: ['wood'],
      fill: deepPark,
    });
    drawPolygonLayer(ctx, layers.landuse, factor, left, top, {
      classes: ['park', 'grass', 'cemetery', 'pitch', 'stadium'],
      fill: colors.park,
    });
    drawPolygonLayer(ctx, layers.park, factor, left, top, {
      fill: colors.park,
    });
  }

  // 4. Water polygons and delicate waterways (rivers, canals, streams).
  drawPolygonLayer(ctx, layers.water, factor, left, top, {
    fill: colors.water,
  });
  drawLineLayer(ctx, layers.waterway, factor, left, top, {
    color: colors.water,
    width: widthAtZoom([0.5, 1.05, 2.2], level, scale),
  });

  // 5. Aeroway aprons/runways.
  const aerowayColor = mixHex(
    colors.land,
    colors.building,
    isDark ? 0.65 : 0.72,
  );
  drawPolygonLayer(ctx, layers.aeroway, factor, left, top, {
    fill: aerowayColor,
  });
  drawLineLayer(ctx, layers.aeroway, factor, left, top, {
    color: aerowayColor,
    width: widthAtZoom([0.8, 1.8, 4.0], level, scale),
  });

  // 6. Buildings (subtle footprints at urban street zoom).
  if (style.showBuildings && level >= 14) {
    const buildingEdge = mixHex(
      colors.building,
      isDark ? '#ffffff' : '#000000',
      isDark ? 0.08 : 0.06,
    );
    drawPolygonLayer(ctx, layers.building, factor, left, top, {
      fill: colors.building,
      stroke: level >= 15 ? buildingEdge : null,
      strokeWidth: 0.45 * scale,
    });
  }

  // 7. Subtle administrative borders (country / department).
  if (level <= 11) {
    drawLineLayer(ctx, layers.boundary, factor, left, top, {
      color: mixHex(colors.land, colors.label, 0.36),
      width: 0.75 * scale,
      dashed: true,
      filter: (feature) =>
        feature.properties?.maritime !== 1 &&
        Number(feature.properties?.admin_level ?? 99) <= (level <= 5 ? 2 : 4),
    });
  }

  // 8. Roads: crisp hairline casings first, then clean fills.
  const allowedRoads =
    ROAD_CLASSES_BY_DETAIL[style.roadDetail] ?? ROAD_CLASSES_BY_DETAIL.full;
  const localCasing = mixHex(
    colors.land,
    isDark ? '#ffffff' : '#000000',
    isDark ? 0.14 : 0.11,
  );
  const majorCasing = mixHex(
    colors.majorRoad,
    isDark ? '#000000' : '#000000',
    isDark ? 0.28 : 0.16,
  );
  const secondaryFill = mixHex(colors.localRoad, colors.majorRoad, 0.35);
  const railColor = mixHex(colors.land, colors.label, 0.34);

  // Casings pass
  for (const spec of ROAD_SPECS) {
    if (!spec.casing || level < spec.minZoom) continue;
    if (!spec.classes.some((c) => allowedRoads.has(c))) continue;
    const width = widthAtZoom(spec.widths, level, scale);
    if (width <= 0.35 * scale) continue;
    drawLineLayer(ctx, layers.transportation, factor, left, top, {
      classes: spec.classes,
      color: spec.major ? majorCasing : localCasing,
      width: width + spec.casing * scale,
      fadeTunnel: true,
    });
  }

  // Road fills pass
  for (const spec of ROAD_SPECS) {
    if (level < spec.minZoom) continue;
    if (!spec.classes.some((c) => allowedRoads.has(c))) continue;
    const width = widthAtZoom(spec.widths, level, scale);
    let color = colors.localRoad;
    if (spec.id === 'rail') color = railColor;
    else if (spec.id === 'path')
      color = mixHex(colors.land, colors.label, 0.24);
    else if (spec.id === 'secondary') color = secondaryFill;
    else if (spec.major) color = colors.majorRoad;
    drawLineLayer(ctx, layers.transportation, factor, left, top, {
      classes: spec.classes,
      color,
      width,
      dashed: Boolean(spec.dashed),
      fadeTunnel: true,
    });
  }

  // 9. Place, POI, and road labels.
  if (style.showLabels || style.showPois) {
    paintTileLabels(ctx, layers, {
      factor,
      left,
      top,
      size,
      level,
      scale,
      colors,
      isDark,
      locale,
      roadDetail: style.roadDetail,
      showLabels: style.showLabels,
      showPois: style.showPois,
    });
  }

  return canvas;
}
