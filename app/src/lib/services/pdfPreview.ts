import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import { readFile } from "@tauri-apps/plugin-fs";

export interface PdfPreviewState {
  page: number;
  pages: number;
  scale: number;
  matches: string;
  error: string;
}

/** A bounded, read-only viewer; document bytes never enter the text editor. */
export function createPdfPreview(
  container: HTMLDivElement,
  viewerElement: HTMLDivElement,
  filePath: string,
  update: (state: Partial<PdfPreviewState>) => void,
) {
  GlobalWorkerOptions.workerSrc = workerUrl;
  const abort = new AbortController();
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  linkService.externalLinkEnabled = false;
  const findController = new PDFFindController({ eventBus, linkService });
  const options = {
    container, viewer: viewerElement, eventBus, linkService, findController,
    annotationMode: AnnotationMode.ENABLE,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    enableAutoLinking: false,
    maxCanvasPixels: 16 * 1024 * 1024,
    imageResourcesPath: "/pdf-resources/images/",
    abortSignal: abort.signal,
  };
  const viewer = new PDFViewer(options);
  linkService.setViewer(viewer);
  let task: ReturnType<typeof getDocument> | undefined;
  let searchQuery = "";
  let ready = false;
  let destroyed = false;
  const listeners: Array<[string, (event: any) => void]> = [];
  function listen(name: string, handler: (event: any) => void) {
    eventBus.on(name, handler);
    listeners.push([name, handler]);
  }
  listen("pagesinit", () => {
    ready = true;
    viewer.currentScaleValue = "page-width";
    update({ pages: viewer.pagesCount, page: 1 });
  });
  listen("pagechanging", ({ pageNumber }) => update({ page: pageNumber }));
  listen("scalechanging", ({ scale }) => update({ scale }));
  listen("updatefindmatchescount", ({ matchesCount }) => {
    update({ matches: searchQuery ? `${matchesCount.current} / ${matchesCount.total}` : "" });
  });
  listen("updatefindcontrolstate", ({ state, matchesCount }) => {
    update({ matches: !searchQuery ? "" : state === 1 ? "No matches" : state === 3 ? "Searching…" : `${matchesCount.current} / ${matchesCount.total}` });
  });
  listen("pagerendered", ({ error }) => {
    if (error) update({ error: "Could not render this PDF page." });
  });
  const loaded = (async () => {
    try {
      const data = await readFile(filePath);
      if (destroyed) return;
      task = getDocument({
        data, enableXfa: false,
        cMapUrl: "/pdf-resources/cmaps/", cMapPacked: true,
        standardFontDataUrl: "/pdf-resources/standard_fonts/",
        wasmUrl: "/pdf-resources/wasm/", iccUrl: "/pdf-resources/iccs/",
      });
      task.onPassword = () => {
        update({ error: "Password-protected PDFs are not supported." });
        void task?.destroy().catch(() => {});
      };
      const document = await task.promise;
      if (destroyed) return;
      linkService.setDocument(document);
      viewer.setDocument(document);
    } catch {
      if (!destroyed) update({ error: "Could not open PDF. The file may be unavailable, damaged, or password-protected." });
    }
  })();

  return {
    loaded,
    goToPage(page: number) {
      if (ready && Number.isInteger(page) && page >= 1 && page <= viewer.pagesCount) viewer.currentPageNumber = page;
    },
    zoom(scale: number | "page-width") {
      if (!ready) return;
      if (scale === "page-width") viewer.currentScaleValue = scale;
      else if (Number.isFinite(scale)) viewer.currentScale = Math.min(4, Math.max(0.25, scale));
    },
    find(value: string, previous = false, again = false) {
      if (!ready) return;
      searchQuery = value;
      eventBus.dispatch("find", {
        source: viewer, type: again ? "again" : "", query: value,
        caseSensitive: false, entireWord: false, highlightAll: true,
        findPrevious: previous, matchDiacritics: false,
      });
      if (!value) update({ matches: "" });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      ready = false;
      abort.abort();
      for (const [name, handler] of listeners) eventBus.off(name, handler);
      viewer.setDocument(null);
      linkService.setDocument(null);
      void task?.destroy().catch(() => {});
    },
  };
}
