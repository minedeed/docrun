import { onBackButtonPress } from "@tauri-apps/api/app";
import type { PluginListener } from "@tauri-apps/api/core";
import { dispatchBack, hasBackHandlers, subscribeBackStack } from "./backStack";

/**
 * Wire the Android system back gesture / button to the in-app back stack.
 *
 * The Tauri listener is registered only while there is an in-app layer to
 * close. When the stack is empty it is removed, so Android handles back
 * natively (predictive back-to-home animation on gesture navigation) instead
 * of the app swallowing the gesture.
 */
export function installAndroidBackHandling(): () => void {
  let listener: PluginListener | null = null;
  let wanted = false;
  let disposed = false;
  let chain: Promise<void> = Promise.resolve();

  const sync = (hasEntries: boolean) => {
    wanted = hasEntries && !disposed;
    chain = chain
      .then(async () => {
        if (wanted && !listener) {
          listener = await onBackButtonPress(() => {
            dispatchBack();
          });
        } else if (!wanted && listener) {
          const current = listener;
          listener = null;
          await current.unregister();
        }
      })
      .catch(() => {
        // Older runtimes without the back-button event: keep default system behavior.
      });
  };

  const unsubscribe = subscribeBackStack(sync);
  sync(hasBackHandlers());

  return () => {
    disposed = true;
    unsubscribe();
    sync(false);
  };
}
