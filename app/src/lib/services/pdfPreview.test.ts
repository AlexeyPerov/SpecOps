import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "@tauri-apps/plugin-fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createPdfPreview } from "./pdfPreview";

const engine = vi.hoisted(() => ({
  options: null as any,
  listeners: new Map<string, (event: any) => void>(),
  dispatch: vi.fn(), setDocument: vi.fn(), destroy: vi.fn(async () => {}),
  viewer: null as any,
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ readFile: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  AnnotationMode: { ENABLE: 1 }, AnnotationEditorType: { DISABLE: -1 }, GlobalWorkerOptions: {},
  getDocument: vi.fn(() => ({ promise: Promise.resolve({ numPages: 3 }), destroy: engine.destroy })),
}));
vi.mock("pdfjs-dist/legacy/web/pdf_viewer.mjs", () => ({
  EventBus: class {
    on(name: string, handler: (event: any) => void) { engine.listeners.set(name, handler); }
    off(name: string) { engine.listeners.delete(name); }
    dispatch = engine.dispatch;
  },
  PDFLinkService: class { setViewer() {} setDocument() {} },
  PDFFindController: class {},
  PDFViewer: class {
    pagesCount = 3; currentPageNumber = 1; currentScale = 1; currentScaleValue = "";
    setDocument = engine.setDocument;
    constructor(options: any) { engine.options = options; engine.viewer = this; }
  },
}));
beforeEach(() => {
  vi.clearAllMocks();
  engine.listeners.clear();
  vi.mocked(readFile).mockResolvedValue(new Uint8Array([1, 2]));
});
const open = () => {
  const update = vi.fn();
  const session = createPdfPreview(document.createElement("div"), document.createElement("div"), "/a.pdf", update);
  return { session, update };
};

describe("PDF preview lifecycle", () => {
  it("loads local bytes with noninteractive forms and no annotation editor or scripting manager", async () => {
    const { session } = open();
    await session.loaded;
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({ data: new Uint8Array([1, 2]), enableXfa: false }));
    expect(engine.options.annotationMode).toBe(1);
    expect(engine.options.annotationEditorMode).toBe(-1);
    expect(engine.options.scriptingManager).toBeUndefined();
    expect(engine.options.linkService.externalLinkEnabled).toBe(false);
    session.destroy();
    expect(engine.options.abortSignal.aborted).toBe(true);
    expect(engine.destroy).toHaveBeenCalledOnce();
    expect(engine.listeners.size).toBe(0);
  });
  it("does not start the engine when closed while file reading is pending", async () => {
    let resolve!: (value: Uint8Array) => void;
    vi.mocked(readFile).mockReturnValue(new Promise(done => { resolve = done; }));
    const { session, update } = open();
    session.destroy();
    resolve(new Uint8Array([1]));
    await session.loaded;
    expect(getDocument).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
  it("reports read errors without unhandled rejections", async () => {
    vi.mocked(readFile).mockRejectedValue(new Error("missing"));
    const { session, update } = open();
    await session.loaded;
    expect(update).toHaveBeenCalledWith({ error: expect.stringContaining("Could not open PDF") });
    session.destroy();
  });
  it("bounds navigation and zoom and supports backwards search", async () => {
    const { session } = open();
    await session.loaded;
    engine.listeners.get("pagesinit")!({});
    session.goToPage(2);
    session.goToPage(NaN);
    session.goToPage(0);
    session.goToPage(4);
    expect(engine.viewer.currentPageNumber).toBe(2);
    session.zoom(8);
    expect(engine.viewer.currentScale).toBe(4);
    session.zoom(0.01);
    expect(engine.viewer.currentScale).toBe(0.25);
    session.find("example", true, true);
    expect(engine.dispatch).toHaveBeenCalledWith("find", expect.objectContaining({ query: "example", type: "again", findPrevious: true, highlightAll: true }));
    session.destroy();
  });
});
