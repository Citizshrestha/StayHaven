// Wait for the server's decision for this walk-in. Never infer permission from the UI role.
export function registrationProblem(response) {
  if (response?.status !== 409 || response.data?.code !== 'REGISTRATION_INCOMPLETE') return null;
  const { missing, canOverride } = response.data.data || {};
  return {
    missing: Array.isArray(missing) ? missing.filter(message => typeof message === 'string') : [],
    canOverride: canOverride === true,
    reason: null,
  };
}

export function walkInOverride(problem) {
  if (!problem?.canOverride || typeof problem.reason !== 'string') return null;
  // Match the server's whitespace normalization before checking length.
  const reason = problem.reason.replace(/\s+/g, ' ').trim();
  return reason.length >= 5 && reason.length <= 300 ? { reason } : null;
}

// Batch responses refer to database IDs. Staff work with the displayed booking reference.
export function failedCheckIns(failed, arrivals) {
  const byId = new Map(arrivals.map(item => [item.recordId || item._id, item]));
  return failed.map(({ bookingId, reason }) => {
    const item = byId.get(bookingId);
    const label = [item?.bookingId || item?.id, item?.guest?.name, item?.room?.number && `Room ${item.room.number}`]
      .filter(Boolean).join(' · ');
    return { bookingId, item, label: label || 'Booking unavailable', reason: reason || 'Check-in failed' };
  });
}
