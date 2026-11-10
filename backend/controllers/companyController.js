import mongoose from 'mongoose';
import { Company } from '../models/company.schema.js';
import { User } from '../models/user.schema.js';

const ALLOWED_COMPANY_FIELDS = [
    'name',
    'legalName',
    'type',
    'description',
    'logo',
    'coverImage',
    'brandColors',
    'contact',
    'address',
    'taxId',
    'businessLicense',
    'billingInfo',
    'settings',
    'notes',
    'tags',
];

const pickCompanyFields = (body) => {
    const source = body && typeof body === 'object' ? body : {};
    const picked = {};
    for (const key of ALLOWED_COMPANY_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(source, key)) {
            picked[key] = source[key];
        }
    }
    return picked;
};

// Create a new company
export const createCompany = async (req, res) => {
    try {
        const userId = req.user._id;
        const userRole = (req.user?.role?.name || req.user?.companyRole || '').toLowerCase();
        if (!['owner', 'admin'].includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: 'Only hotel owners can register a company'
            });
        }

        // Check if user already has a company
        const existingCompany = await Company.findOne({ owner: userId });
        if (existingCompany || req.user.company) {
            return res.status(400).json({
                success: false,
                message: 'You already have a company registered'
            });
        }

        const companyData = {
            ...pickCompanyFields(req.body),
            owner: userId,
        };

        const company = await Company.create(companyData);

        // Update user with company reference and role
        await User.findByIdAndUpdate(userId, {
            company: company._id,
            companyRole: 'owner',
        });

        res.status(201).json({
            success: true,
            message: 'Company created successfully',
            data: company
        });
    } catch (error) {
        res.status(400).json({
            success: false,
            message: error.message || 'Failed to create company'
        });
    }
};

// Get company details
export const getCompany = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }
        // Query-scoped by owner for security (users can only view their own company)
        const company = await Company.findOne({
            _id: req.params.id,
            owner: req.user._id
        })
            .populate('owner', 'fullname email contact')
            .populate('admins.user', 'fullname email');

        if (!company) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }

        res.json({
            success: true,
            data: company
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Failed to fetch company details'
        });
    }
};

// Get my company
export const getMyCompany = async (req, res) => {
    try {
        const company = await Company.findOne({ owner: req.user._id })
            .populate('owner', 'fullname email contact');

        if (!company) {
            return res.status(404).json({
                success: false,
                message: 'No company found'
            });
        }

        res.json({
            success: true,
            data: company
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Failed to fetch company details'
        });
    }
};

// Update company
export const updateCompany = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }
        // Query-scoped by owner for security (users can only update their own company)
        const company = await Company.findOne({
            _id: req.params.id,
            owner: req.user._id
        });

        if (!company) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }

        const safeUpdates = pickCompanyFields(req.body);
        const updatedCompany = await Company.findByIdAndUpdate(
            req.params.id,
            { $set: safeUpdates },
            { new: true, runValidators: true }
        );

        res.json({
            success: true,
            message: 'Company updated successfully',
            data: updatedCompany
        });
    } catch (error) {
        res.status(400).json({
            success: false,
            message: error.message || 'Failed to update company'
        });
    }
};

// Get company properties
export const getCompanyProperties = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }
        // Verify user owns this company before listing properties
        const company = await Company.findOne({
            _id: req.params.id,
            owner: req.user._id
        });

        if (!company) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }

        const { Hotel } = await import('../models/hotel.schema.js');

        const properties = await Hotel.find({ company: req.params.id });

        res.json({
            success: true,
            count: properties.length,
            data: properties
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Failed to fetch company properties'
        });
    }
};

// Get company users
export const getCompanyUsers = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }
        // Verify user owns this company before listing users
        const company = await Company.findOne({
            _id: req.params.id,
            owner: req.user._id
        });

        if (!company) {
            return res.status(404).json({
                success: false,
                message: 'Company not found or access denied'
            });
        }

        const users = await User.find({ company: req.params.id })
            .select('-password -refreshToken -previousRefreshTokenHash -resetOtp -resetOtpExpireAt -inviteToken -googleId');

        res.json({
            success: true,
            count: users.length,
            data: users
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Failed to fetch company users'
        });
    }
};
