# m64-spec-briefs-view — non-blocking findings

- rev-0001 `src/client/components/code-spec-projects/SpecBriefsList.tsx:243` — "Show more" is offered whenever the last page is full (20); when the filtered count is an exact multiple of 20, one extra click fetches an empty page. Fix: request limit+1 rows. **Left for the human** (changes the paging requests the Show more test asserts).
