// An amount in rupees written out the way Nepali bills do, with lakh and crore:
// 112430.5 → "Rupees One Lakh Twelve Thousand Four Hundred Thirty and Fifty Paisa Only".

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const belowHundred = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);

const belowThousand = (n) => {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
};

function wholeNumber(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 10000000);
  if (crore) parts.push(`${wholeNumber(crore)} Crore`);
  let rest = n % 10000000;
  const lakh = Math.floor(rest / 100000);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  rest %= 100000;
  const thousand = Math.floor(rest / 1000);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  rest %= 1000;
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

export function amountInWords(amount) {
  const paisaTotal = Math.round(Math.abs(Number(amount) || 0) * 100);
  const rupees = Math.floor(paisaTotal / 100);
  const paisa = paisaTotal % 100;
  const words = `Rupees ${wholeNumber(rupees)}${paisa ? ` and ${belowHundred(paisa)} Paisa` : ''} Only`;
  return Number(amount) < 0 ? `Minus ${words}` : words;
}
