import axiosClient from '../client';

// Guest: buy, renew and read their own membership.
const GUEST = '/api/v1/memberships';
// Superadmin: members, bank transfers, StayHaven's bank account.
const ADMIN = '/api/v1/superadmin/memberships';

const data = (response) => response.data;

export const getMyMembership = () => axiosClient.get(`${GUEST}/me`).then(data);
export const getMembershipPaymentOptions = () => axiosClient.get(`${GUEST}/payment-options`).then(data);
export const getMembershipPurchase = (id) => axiosClient.get(`${GUEST}/purchases/${encodeURIComponent(id)}`).then(data);

// Wallet purchases need an Idempotency-Key so a double tap or reload never charges twice.
export const purchaseMembership = (payload, idempotencyKey) =>
  axiosClient.post(`${GUEST}/purchase`, payload, {
    timeout: 30000,
    ...(idempotencyKey && { headers: { 'Idempotency-Key': idempotencyKey } }),
  }).then(data);

export const confirmMembershipCard = (paymentIntentId, purchaseId) =>
  axiosClient.post(`${GUEST}/confirm-card`, { paymentIntentId, purchaseId }, { timeout: 30000 }).then(data);

export const listMemberships = (params = {}) => axiosClient.get(ADMIN, { params }).then(data);
export const approveMembershipTransfer = (id) => axiosClient.post(`${ADMIN}/${id}/approve`).then(data);
export const rejectMembershipTransfer = (id, reason) => axiosClient.post(`${ADMIN}/${id}/reject`, { reason }).then(data);
export const cancelMemberMembership = (id, reason) => axiosClient.post(`${ADMIN}/${id}/cancel`, { reason }).then(data);
export const extendMemberMembership = (id, days) => axiosClient.post(`${ADMIN}/${id}/extend`, { days }).then(data);
export const resolveMembershipReview = (id, action, note) => axiosClient.post(`${ADMIN}/${id}/resolve`, { action, note }).then(data);
// The member's transfer screenshot when the server keeps it itself (row.proofPath).
export const getMembershipProof = (id) => axiosClient.get(`${ADMIN}/${encodeURIComponent(id)}/proof`, { responseType: 'blob' }).then((r) => r.data);
export const getMembershipBankAccount = () => axiosClient.get(`${ADMIN}/bank-account`).then(data);
export const saveMembershipBankAccount = (account) => axiosClient.put(`${ADMIN}/bank-account`, account).then(data);
