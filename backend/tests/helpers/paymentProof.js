// Bank / QR payments need a payment screenshot. Tests that aren't about the
// screenshot get one made for them, as if the guest had attached it.
export async function withProof(req) {
  const details = req?.body?.bankTransferDetails;
  if (!details || typeof details !== 'object' || 'proofId' in details || !req.user?._id) return req;
  const { PaymentProof } = await import('../../models/paymentProof.schema.js');
  const proof = await PaymentProof.create({ user: req.user._id, data: Buffer.from('test'), contentType: 'image/png' });
  return { ...req, body: { ...req.body, bankTransferDetails: { ...details, proofId: String(proof._id) } } };
}
