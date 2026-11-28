import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./ui/theme.css";
import { render } from "preact";
import { effect } from "@preact/signals";
import { installKeyboard } from "./app/actions";
import * as C from "./app/controller";
import * as E from "./app/edit";
import * as S from "./app/store";
import { App } from "./ui/App";

installKeyboard();
// Camera preferences follow their signals.
effect(() => {
  C.viewer.setFov(S.fov.value);
  C.viewer.lookSensitivity = S.lookSensitivity.value;
  C.viewer.invertLook = S.invertLook.value;
});
render(<App />, document.getElementById("app")!);
void C.boot();

// Hooks for automated checks and the browser console.
Object.assign(window, {
  __gullymop: {
    viewer: C.viewer,
    textures: C.textures,
    loadDemo: C.loadDemo,
    addEntries: C.addEntries,
    getBuilt: () => S.built.value,
    getSession: () => S.session.value,
    getSelection: () => S.selection.value,
    setSelection: C.setSelection,
    store: S,
    edit: E,
    timings: C.rebuildTimings,
  },
});
