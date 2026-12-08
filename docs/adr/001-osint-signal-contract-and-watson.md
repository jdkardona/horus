# ADR-001: Contrato Canónico de Señales OSINT y Arquitectura Watson (RTS + Watchlists)

- **Estado**: Aceptado
- **Fecha**: 2026-12-08
- **Ámbito**: Capas de datos de Horus (`news-rss`, `ucdp-colombia`, futuras cámaras públicas) y futuro módulo analítico **Watson** (`RTS` + `Watchlists`).

## Contexto

Horus evolucionará de un visor de capas geoespaciales a una plataforma de inteligencia de fuentes abiertas (_All-Source OSINT_). Apilar capas independientes sobre el globo genera sobrecarga cognitiva; el analista necesita:

1. **Búsqueda transversal en tiempo real (`RTS` — Real Time Search)** por tema, personaje público o palabra clave en todas las capas relevantes.
2. **Watchlists (Temas de Interés)** con monitoreo continuo en backend, filtro geográfico opcional (ciudad/radio o polígono), palabras clave, capas suscritas y umbral de criticidad.
3. **Alertas enriquecidas e informes ejecutivos multi-capa**, operables en **Nivel 1 (gratis, determinístico)** y **Nivel 2 (opcional con Gemini API / voz)**.

Para evitar reescribir cada capa cuando se construya Watson, toda capa nueva y existente relevante debe exponer sus registros en un formato común.

## Decisión

### 1. Contrato Canónico de Señal (`src/osint/signalContract.js`)

Toda fuente OSINT normaliza sus registros a la estructura `OsintSignal`:

```ts
interface OsintSignal {
  id: string; // '<layerId>:<localId>' único y estable
  layerId: string; // ej. 'news-rss', 'ucdp-colombia', 'cctv', 'earthquakes'
  source: string; // nombre legible del medio o entidad
  sourceType: 'rss' | 'social' | 'official' | 'sensor';
  kind:
    | 'news'
    | 'social'
    | 'conflict'
    | 'camera'
    | 'hazard'
    | 'movement'
    | 'infrastructure';
  title: string;
  summary: string;
  text: string; // texto normalizado en minúsculas sin tildes para búsqueda
  lat: number | null;
  lon: number | null;
  region: string | null; // ej. 'Cali, Valle del Cauca'
  publishedAt: string; // ISO-8601 UTC
  timestamp: number; // epoch ms
  severity: 1 | 2 | 3 | 4 | 5; // 1=info, 2=baja, 3=media, 4=alta, 5=crítica
  tags: string[];
  url: string | null;
  imageUrl: string | null;
}
```

### 2. Política de profundidad temporal (RTS y Watchlist)

- Por defecto, toda consulta y monitoreo ordena **lo más reciente primero** con una ventana máxima de **7 días (`168 h`)**.
- La profundidad temporal es siempre configurable por el usuario (`24 h`, `72 h`, `7 d`, `30 d` o rango personalizado).

### 3. Separación de responsabilidades

- **Capas (`News`, `Conflicto Armado`, `Cámaras`)**: responsables únicamente de ingesta, validación, geocodificación y visualización base.
- **Watson (Fase 3)**: responsable de correlación transversal (`RTS`), análisis de sentimiento (Nivel 1 léxico / Nivel 2 Gemini), persistencia local (SQLite FTS5), reglas de `Watchlist`, alertas enriquecidas e informes ejecutivos (texto y voz).

### 4. Frontera ética y de fuentes

Horus/Watson consume exclusivamente **fuentes abiertas públicas** (RSS/Atom, feeds sociales públicos con acceso permitido o API oficial configurada por el usuario, datos abiertos gubernamentales y cámaras públicas legítimas). Quedan fuera de alcance el reconocimiento facial privado, la extracción de datos personales privados y el escaneo no autorizado de dispositivos.

## Consecuencias

- **Positivas**: Cada capa nueva (empezando por Noticias RSS/Redes y Cámaras públicas) nace inmediatamente indexable y correlacionable por Watson sin retrabajo.
- **Compromisos**: Cada adaptador de capa debe mapear su esquema nativo a `OsintSignal` y mantener la geocodificación conservadora para evitar falsos positivos.
