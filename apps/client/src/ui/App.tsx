import type { JSX } from "preact";
import * as S from "../app/store";
import { ContextMenu } from "./ContextMenu";
import { Dialogs } from "./Dialogs";
import { Editor } from "./Editor";
import { Lobby } from "./Lobby";

export function App(): JSX.Element {
  return (
    <>
      {S.inEditor.value ? <Editor /> : <Lobby />}
      <Dialogs />
      <ContextMenu />
    </>
  );
}
