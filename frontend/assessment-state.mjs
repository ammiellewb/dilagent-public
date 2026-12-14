// Cached assessment output stays on the confirmed case. Invalidation is synchronous with Apply.
export function previousAssessment(assessment) {
  const result = assessment?.result ?? assessment?.previous;
  if (!result?.collection_version || !Array.isArray(result.items)) return null;
  const {case_id, case_revision, items, collection_version, domain_fingerprints, passages = []} = result;
  return {case_id, case_revision, items, collection_version, domain_fingerprints, passages};
}

export function invalidateAssessment(assessment, caseId, previousRevision, revision, change) {
  const previous = previousAssessment(assessment);
  const relevant = previous?.case_id === caseId ? previous : null;
  const impact = change?.impact;
  const covered = relevant?.case_revision === previousRevision && impact && !impact.full_review;
  const domains = new Set(impact?.domains ?? []);
  const ids = new Set(impact?.fact_ids ?? []);
  const items = (assessment?.case_id === caseId && assessment.items ? assessment.items : relevant?.items ?? [])
    .map(item => ({
      ...item, case_revision: revision,
      review_status: !covered || item.review_status === 'awaiting_review' ||
        !item.dependency_domains?.length || item.dependency_domains.some(domain => domains.has(domain)) ||
        item.supporting_fact_ids.some(id => ids.has(id)) ? 'awaiting_review' : item.review_status,
    }));
  return {case_id: caseId, case_revision: revision, status: 'awaiting_review', items, previous: relevant, change,
    passages: assessment?.result?.passages ?? assessment?.passages ?? []};
}
