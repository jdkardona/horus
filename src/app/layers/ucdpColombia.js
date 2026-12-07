import { createUcdpColombiaLayer } from '../../layers/ucdpColombia/index.js';
import { overlayHost } from './overlayHost.js';
import { inputFor } from '../../input/dispatcher.js';
import * as picking from '../../data/pickRegistry.js';
import * as context from '../../data/contextStore.js';
import {
  cockpitHoldsCamera,
  isPointerFree,
} from '../../data/inputOwnership.js';
import { CONTEXT_SHOW_VIEW_EVENT } from '../../ui/contextEvents.js';
import { requestWorldFocus } from '../../worldFocus.js';
import { t } from '../../i18n/index.js';

/**
 * Wire the UCDP Colombia historical conflict layer to the application overlay
 * host, shared input dispatcher, pick registry and Context store.
 */
export function createApplicationUcdpColombia(options) {
  return createUcdpColombiaLayer({
    overlayHost,
    input: (viewer) => inputFor(viewer),
    picking,
    context,
    pointer: {
      isPointerFree: () => isPointerFree() && !cockpitHoldsCamera(),
    },
    focus: { requestWorldFocus },
    showClusterList: () =>
      globalThis.dispatchEvent?.(
        new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
          detail: { list: 'ucdp-colombia' },
        }),
      ),
    revealEventCard: () =>
      globalThis.dispatchEvent?.(
        new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
          detail: { inspect: true, card: true },
        }),
      ),
    text: { t },
    ...options,
  });
}
