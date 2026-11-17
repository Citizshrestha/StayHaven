export const formatReviewCount = (count) => {
  return `(${Number(count || 0).toLocaleString()} reviews)`;
};
