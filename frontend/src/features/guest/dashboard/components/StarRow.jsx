import React from 'react';
import PropTypes from 'prop-types';
import { Star } from 'lucide-react';

// Read-only 1–5 star display with a text label for screen readers.
const StarRow = ({ value, className = 'w-4 h-4' }) => (
  <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${value} out of 5 stars`}>
    {[1, 2, 3, 4, 5].map((n) => (
      <Star key={n} aria-hidden="true" className={`${className} ${n <= value ? 'fill-amber-400 text-amber-400' : 'text-(--g-border-strong)'}`} />
    ))}
  </span>
);
StarRow.propTypes = { value: PropTypes.number.isRequired, className: PropTypes.string };
export default StarRow;
