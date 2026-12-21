// The degree line: studyType and area joined by a space, as Bobby attested the row
// ("BA Architecture & Sculpture"; facto graph copy, the education[0].area sign record names
// the composite). One function, so every surface (JSON-LD, /, /resume, index.md, /resume.md)
// and the copy catalog render it alike.
export const degreeOf = (e) => [e.studyType, e.area].filter(Boolean).join(" ");
