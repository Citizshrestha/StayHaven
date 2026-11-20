import mongoose from 'mongoose';

const feedbackSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
    },
    phoneNo: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
    },
    address: {
      type: String,
      trim: true,
    },
    feedback: {
      type: String,
      required: [true, 'Feedback message is required'],
      trim: true,
    },
    // Where it came from: the Contact us form or the Feedback form.
    source: {
      type: String,
      enum: ['contact', 'feedback'],
      default: 'feedback',
    },
    // Contact us form only.
    subject: {
      type: String,
      trim: true,
      maxlength: 150,
    },
    // pending = new, reviewed = read, resolved = dealt with
    status: {
      type: String,
      enum: ['pending', 'reviewed', 'resolved'],
      default: 'pending',
    },
    ipAddress: {
      type: String,
    },
    // Answers sent from the superadmin inbox (each one was e-mailed to the visitor).
    replies: [
      {
        body: { type: String, required: true, trim: true, maxlength: 5000 },
        sentBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        sentByName: { type: String, trim: true },
        sentAt: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
  }
);

// Index for searching and filtering
feedbackSchema.index({ createdAt: -1 });
feedbackSchema.index({ status: 1 });
feedbackSchema.index({ source: 1, status: 1, createdAt: -1 });

const Feedback = mongoose.model('Feedback', feedbackSchema);

export default Feedback;
