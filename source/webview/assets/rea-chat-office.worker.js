import { getPopcornWalnutReaderExports } from "./walnut-reader.worker-e7df92a663e6.js";
import { officeModelText } from "./rea-chat-office-text.js";
self.onmessage = async ({ data }) => {
  try {
    if (!(data.bytes instanceof Uint8Array) || !data.bytes.length || data.bytes.length > 10 * 1024 * 1024) throw Error("Office 文件大小无效");
    const reader = await getPopcornWalnutReaderExports(new URL("./", import.meta.url));
    let proto;
    if (data.importKind === "docx") {
      const { r: model } = await import("./document-cc45b5e846ef.js");
      proto = model.Document.decode(reader.DocxReader.ExtractDocxProto(data.bytes, false));
    } else if (data.importKind === "pptx") {
      const { E: model } = await import("./presentation-3f1696af1234.js");
      proto = model.Presentation.decode(reader.PptxReader.ExtractSlidesProto(data.bytes, false));
    } else if (data.importKind === "xlsx") {
      const { T: model } = await import("./spreadsheet-7afc704ec678.js");
      proto = model.Workbook.decode(reader.XlsxReader.ExtractXlsxProto(data.bytes, false));
    } else throw Error("不支持的 Office 文件类型");
    self.postMessage({ ...officeModelText(data.importKind, proto), proto });
  } catch (error) { self.postMessage({ error: /Office|文档|字符|内容/.test(error?.message ?? "") ? error.message : "无法读取这个 Office 文件，请检查文件是否损坏、加密或导出为标准 Office 格式后重试" }); }
};
