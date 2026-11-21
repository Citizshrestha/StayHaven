export const OWNER_EMPTY = { businessName: '', phone: '', street: '', city: '', state: '', postalCode: '' };

// Business details needed when an account outside any company becomes a Hotel
// Owner: the company profile is created with them on Save.
export const validateOwnerDetails = (form) => {
  const e = {};
  if (form.businessName.trim().length < 2) e.businessName = 'Enter the business name';
  const digits = form.phone.replace(/\D/g, '');
  if (!/^\+?[\d\s\-()]{7,30}$/.test(form.phone.trim()) || digits.length < 7) e.phone = 'Enter a valid phone number';
  if (!form.street.trim()) e.street = 'Enter the street address';
  if (!form.city.trim()) e.city = 'Enter the city';
  if (!form.state) e.state = 'Choose the province';
  return e;
};
