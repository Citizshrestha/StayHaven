import React, { useState } from 'react';
import { Mail, Phone, Send, MapPin, Clock, CheckCircle2 } from 'lucide-react';
import axiosClient from '../../../../core/api/client';
import { usePageMeta } from '../../hotels/lib/pageMeta';
import { useContent } from '../../../../core/hooks/useContent';
import { getFooterContent } from '../../../../core/api/services/content.service';
import './Contactus.css';

const EMPTY = { name: '', email: '', phone: '', subject: '', message: '', website: '' };

const ContactUs = () => {
  const [formData, setFormData] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  // Contact details are edited in Content → Footer, shared with the site footer.
  const { data: footerData, loading: contactLoading } = useContent('footer', getFooterContent);
  const contact = footerData?.[0]?.contactInfo || {};
  const telHref = contact.phone ? `tel:${contact.phone.replace(/[^\d+]/g, '')}` : null;

  usePageMeta({
    title: 'Contact us',
    description: 'Contact the StayHaven team for help with a booking, a stay or listing your hotel.',
  });

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: '' }));
  };

  const validateForm = () => {
    const next = {};
    if (!formData.name.trim()) next.name = 'Name is required';
    if (!formData.email.trim()) next.email = 'Email is required';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email.trim())) next.email = 'Email is invalid';
    if (formData.phone.replace(/\D/g, '').length < 7) next.phone = 'Enter a phone number we can reach you on';
    if (!formData.subject.trim()) next.subject = 'Subject is required';
    if (!formData.message.trim()) next.message = 'Message is required';
    return next;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const found = validateForm();
    setErrors(found);
    if (Object.keys(found).length) return;

    setIsSubmitting(true);
    setSubmitError('');
    try {
      // Same public (rate limited) inbox the feedback form writes to. Nothing is faked client-side.
      await axiosClient.post('/api/v1/feedback', {
        fullName: formData.name.trim(),
        phoneNo: formData.phone.trim(),
        email: formData.email.trim(),
        source: 'contact',
        subject: formData.subject.trim(),
        feedback: formData.message.trim(),
        website: formData.website, // spam trap, empty for people
      });
      setIsSubmitted(true);
      setFormData(EMPTY);
    } catch (err) {
      setSubmitError(err?.response?.data?.message || 'Your message could not be sent. Please try again in a moment.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const field = (id, label, props, wide = false) => (
    <div className={`cu-field ${wide ? 'cu-wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {props.rows ? (
        <textarea id={id} name={id} value={formData[id]} onChange={handleChange} aria-invalid={!!errors[id]} aria-describedby={errors[id] ? `${id}-err` : undefined} {...props} />
      ) : (
        <input id={id} name={id} value={formData[id]} onChange={handleChange} aria-invalid={!!errors[id]} aria-describedby={errors[id] ? `${id}-err` : undefined} {...props} />
      )}
      {errors[id] && <span id={`${id}-err`} className="cu-error">{errors[id]}</span>}
    </div>
  );

  const hasDetails = contact.phone || contact.email || contact.address || contact.hours;

  return (
    <main className="cu-page">
      <div className="cu-shell">
        <header className="cu-head">
          <h1>Contact us</h1>
          <p>Questions about a booking, a stay or listing your hotel? Send a message and we will reply by email or phone.</p>
        </header>

        <div className="cu-grid">
          <section className="cu-card" aria-labelledby="cu-form-title">
            {isSubmitted ? (
              <div className="cu-done" role="status">
                <CheckCircle2 size={40} aria-hidden="true" />
                <h2 id="cu-form-title">Message sent</h2>
                <p>Thanks for writing. We will reply to the email or phone number you gave us.</p>
                <button type="button" className="cu-secondary" onClick={() => setIsSubmitted(false)}>Send another message</button>
              </div>
            ) : (
              <>
                <h2 id="cu-form-title" className="cu-card-title">Send a message</h2>
                <form className="cu-form" onSubmit={handleSubmit} noValidate>
                  {submitError && <div role="alert" className="cu-alert cu-wide">{submitError}</div>}
                  {/* Spam trap: hidden from people and screen readers, bots fill it in. */}
                  <div className="cu-trap" aria-hidden="true">
                    <label htmlFor="website">Leave this empty</label>
                    <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" value={formData.website} onChange={handleChange} />
                  </div>
                  {field('name', 'Your name', { type: 'text', autoComplete: 'name', maxLength: 100, placeholder: 'Full name' })}
                  {field('email', 'Email', { type: 'email', autoComplete: 'email', inputMode: 'email', maxLength: 100, placeholder: 'you@example.com' })}
                  {field('phone', 'Phone', { type: 'tel', autoComplete: 'tel', inputMode: 'tel', maxLength: 20, placeholder: '+977 98XXXXXXXX' })}
                  {field('subject', 'Subject', { type: 'text', maxLength: 150, placeholder: 'What is this about?' })}
                  {field('message', 'Message', { rows: 4, maxLength: 2000, placeholder: 'How can we help?' }, true)}
                  <button type="submit" className="cu-submit cu-wide" disabled={isSubmitting}>
                    {isSubmitting ? (<><span className="cu-spinner" aria-hidden="true" /> Sending…</>) : (<><Send size={18} aria-hidden="true" /> Send message</>)}
                  </button>
                </form>
              </>
            )}
          </section>

          <aside className="cu-info" aria-label="Contact details">
            <h2>Other ways to reach us</h2>
            {hasDetails ? (
              <ul>
                {contact.phone && (
                  <li><Phone size={20} aria-hidden="true" /><div><span>Phone</span><a href={telHref}>{contact.phone}</a></div></li>
                )}
                {contact.email && (
                  <li><Mail size={20} aria-hidden="true" /><div><span>Email</span><a href={`mailto:${contact.email}`}>{contact.email}</a></div></li>
                )}
                {contact.address && (
                  <li><MapPin size={20} aria-hidden="true" /><div><span>Office</span><p>{contact.address}</p></div></li>
                )}
                {contact.hours && (
                  <li><Clock size={20} aria-hidden="true" /><div><span>Support hours</span><p>{contact.hours}</p></div></li>
                )}
              </ul>
            ) : (
              !contactLoading && <p className="cu-info-empty">Use the form and we will reply by email.</p>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
};

export default ContactUs;
