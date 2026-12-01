export const attachmentTextLimit = 64 * 1024;
export const documentSizeLimit = 10 * 1024 * 1024;
export const documentFormats = ['pdf', 'docx', 'xlsx'] as const;
export const dashboardAttachmentFormats = ['csv', 'md', ...documentFormats] as const;
export type DocumentFormat = (typeof documentFormats)[number];

export function isDocumentFormat(value: string | null | undefined): value is DocumentFormat {
  return documentFormats.some((format) => format === value);
}
