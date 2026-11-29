// Share code-only navigation intent with React.lazy. Retain rejection as well:
// a failed module belongs to the existing explicit page-reload recovery.
let sectionDetailModule: ReturnType<typeof importSectionDetail> | undefined;
const importSectionDetail = () => import("./SectionDetail");

export const loadSectionDetail = () => sectionDetailModule ??= importSectionDetail();
