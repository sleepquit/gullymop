/** Licenses an owner can attach when making a map public. */
export interface License {
  id: string;
  label: string;
  url: string;
  /** Whether visitors may download the .map. */
  download: boolean;
}

export const LICENSES: License[] = [
  { id: "view-only", label: "View only (no download)", url: "", download: false },
  { id: "cc0", label: "CC0 (public domain)", url: "https://creativecommons.org/publicdomain/zero/1.0/", download: true },
  { id: "cc-by", label: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/", download: true },
  { id: "cc-by-sa", label: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/", download: true },
  { id: "cc-by-nc", label: "CC BY-NC 4.0", url: "https://creativecommons.org/licenses/by-nc/4.0/", download: true },
  { id: "cc-by-nc-sa", label: "CC BY-NC-SA 4.0", url: "https://creativecommons.org/licenses/by-nc-sa/4.0/", download: true },
];

export const licenseById = (id: unknown): License | undefined => LICENSES.find((l) => l.id === id);
