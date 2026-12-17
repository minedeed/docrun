import type { JSONContent } from "@tiptap/react";
import { markdownToRawHtml } from "./markdownCore";
import { tiptapJsonToMarkdown } from "./tiptapJsonToMarkdown";

type WorkerRequest =
  | { id: number; type: "serialize"; doc: JSONContent }
  | { id: number; type: "parse"; markdown: string };

interface WorkerResponse {
  id: number;
  result?: string;
  error?: string;
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    const result =
      msg.type === "parse"
        ? markdownToRawHtml(msg.markdown)
        : tiptapJsonToMarkdown(msg.doc);
    const resp: WorkerResponse = { id: msg.id, result };
    self.postMessage(resp);
  } catch (err) {
    const resp: WorkerResponse = { id: msg.id, error: String(err) };
    self.postMessage(resp);
  }
};
