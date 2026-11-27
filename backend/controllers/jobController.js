const Job = require('../models/Job');
const mongoose = require('mongoose');
const { notifyUser } = require('./notificationController');
const { getFileUrl } = require('../middleware/upload');
const { escapeRegex, isValidObjectId } = require('../utils/sanitize');

const VALID_APPLICATION_STATUSES = ['pending', 'reviewed', 'accepted', 'rejected'];

// @desc    Get paginated/filtered jobs
// @route   GET /api/jobs
// @access  Private
const getJobs = async (req, res) => {
  try {
    const { cursor, limit = 12, type, locationType, skills, search } = req.query;
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 12, 1), 30);

    const filter = { status: 'open' };

    if (type && type !== 'all') {
      filter.type = type;
    }
    if (locationType && locationType !== 'all') {
      filter.locationType = locationType;
    }
    if (skills && String(skills).trim() !== '') {
      const skillsArr = String(skills)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (skillsArr.length > 0) {
        filter.skills = { $in: skillsArr };
      }
    }
    if (search && String(search).trim() !== '') {
      // Escape regex metacharacters so developer terms like "C++" or "C#" never crash
      const safePattern = escapeRegex(String(search).trim());
      const regex = new RegExp(safePattern, 'i');
      filter.$or = [{ title: regex }, { company: regex }, { description: regex }, { skills: regex }];
    }

    if (cursor && mongoose.Types.ObjectId.isValid(cursor)) {
      filter._id = { $lt: new mongoose.Types.ObjectId(cursor) };
    }

    const jobs = await Job.find(filter)
      .sort({ _id: -1 })
      .limit(limitNum + 1)
      .populate('postedBy', 'name email profilePicture role location');

    const hasMore = jobs.length > limitNum;
    const pageJobs = hasMore ? jobs.slice(0, limitNum) : jobs;
    const nextCursor = hasMore && pageJobs.length > 0 ? pageJobs[pageJobs.length - 1]._id : null;

    const transformedJobs = pageJobs.map((job) => {
      const jobObj = job.toObject();
      jobObj.applicationsCount = job.applications.length;
      jobObj.hasApplied = job.applications.some(
        (a) => a.applicant && a.applicant.toString() === req.user._id.toString()
      );
      delete jobObj.applications;
      return jobObj;
    });

    res.status(200).json({
      success: true,
      jobs: transformedJobs,
      pagination: {
        nextCursor,
        hasMore
      }
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Create a new job/gig/collab listing
// @route   POST /api/jobs
// @access  Private
const createJob = async (req, res) => {
  try {
    const {
      title,
      company,
      companyLogo,
      description,
      requirements,
      skills,
      type,
      locationType,
      location,
      budget
    } = req.body || {};

    if (!title || !company || !description) {
      return res.status(400).json({
        success: false,
        message: 'Title, company, and description are required'
      });
    }

    let processedSkills = [];
    if (Array.isArray(skills)) processedSkills = skills.map((s) => String(s).trim()).filter(Boolean);
    else if (typeof skills === 'string') processedSkills = skills.split(',').map((s) => s.trim()).filter(Boolean);

    let processedRequirements = [];
    if (Array.isArray(requirements)) processedRequirements = requirements.map((r) => String(r).trim()).filter(Boolean);
    else if (typeof requirements === 'string') processedRequirements = requirements.split('\n').map((r) => r.trim()).filter(Boolean);

    const newJob = await Job.create({
      title: String(title).trim(),
      company: String(company).trim(),
      companyLogo: companyLogo || req.user.profilePicture || '',
      description: String(description).trim(),
      requirements: processedRequirements,
      skills: processedSkills,
      type: type || 'full-time',
      locationType: locationType || 'remote',
      location: location || '',
      budget: budget || {},
      postedBy: req.user._id
    });

    const populatedJob = await Job.findById(newJob._id).populate(
      'postedBy',
      'name email profilePicture role location'
    );

    const jobObj = populatedJob.toObject();
    jobObj.applicationsCount = 0;
    jobObj.hasApplied = false;
    delete jobObj.applications;

    res.status(201).json({
      success: true,
      job: jobObj
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get single job details
// @route   GET /api/jobs/:id
// @access  Private
const getJobById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }

    const job = await Job.findById(req.params.id)
      .populate('postedBy', 'name email profilePicture role location githubUsername bio')
      .populate('applications.applicant', 'name email profilePicture role skills location githubUsername githubUrl bio');

    if (!job) {
      return res.status(404).json({ success: false, message: 'Job listing not found' });
    }

    const isOwner = Boolean(
      job.postedBy && job.postedBy._id && job.postedBy._id.toString() === req.user._id.toString()
    );
    const jobObj = job.toObject();
    jobObj.applicationsCount = job.applications.length;
    jobObj.hasApplied = job.applications.some(
      (a) => a.applicant && a.applicant._id && a.applicant._id.toString() === req.user._id.toString()
    );
    jobObj.isOwner = isOwner;

    if (!isOwner) {
      delete jobObj.applications;
    }

    res.status(200).json({
      success: true,
      job: jobObj
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Apply to a job (atomic duplicate-application prevention)
// @route   POST /api/jobs/:id/apply
// @access  Private
const applyToJob = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }

    const { coverNote } = req.body || {};
    const job = await Job.findById(req.params.id).select('title status postedBy applications.applicant');

    if (!job) {
      return res.status(404).json({ success: false, message: 'Job listing not found' });
    }

    if (job.status !== 'open') {
      return res.status(400).json({ success: false, message: 'This job listing is closed' });
    }

    if (job.postedBy.toString() === req.user._id.toString()) {
      return res.status(400).json({ success: false, message: 'You cannot apply to your own job listing' });
    }

    const resumeFile = req.files?.resume?.[0];
    const resumeData = resumeFile
      ? {
          url: getFileUrl(resumeFile, 'documents'),
          filename: resumeFile.filename,
          originalName: resumeFile.originalname
        }
      : { url: '', filename: '', originalName: '' };

    const additionalFiles = req.files?.additionalDocuments || [];
    const additionalDocuments = additionalFiles.map((file) => ({
      url: getFileUrl(file, 'documents'),
      filename: file.filename,
      originalName: file.originalname
    }));

    // Atomic conditional push prevents race-condition duplicate applications
    const updatedJob = await Job.findOneAndUpdate(
      {
        _id: req.params.id,
        status: 'open',
        'applications.applicant': { $ne: req.user._id }
      },
      {
        $push: {
          applications: {
            applicant: req.user._id,
            coverNote: coverNote ? String(coverNote).trim() : '',
            resume: resumeData,
            additionalDocuments,
            status: 'pending',
            appliedAt: new Date()
          }
        }
      },
      { new: true }
    );

    if (!updatedJob) {
      return res.status(400).json({
        success: false,
        message: 'You have already applied to this position'
      });
    }

    notifyUser({
      recipient: job.postedBy,
      sender: req.user._id,
      type: 'job_application',
      entityId: job._id,
      entityModel: 'Job',
      message: `Applied to your listing: "${job.title}"`
    });

    res.status(200).json({
      success: true,
      message: 'Application submitted successfully',
      applicationsCount: updatedJob.applications.length
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Update application status (with enum validation + applicant notification)
// @route   PUT /api/jobs/:id/application/:applicationId/status
// @access  Private
const updateApplicationStatus = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id) || !isValidObjectId(req.params.applicationId)) {
      return res.status(400).json({ success: false, message: 'Invalid job or application ID' });
    }

    const { status } = req.body || {};
    if (!status || !VALID_APPLICATION_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Must be one of: ${VALID_APPLICATION_STATUSES.join(', ')}`
      });
    }

    const job = await Job.findById(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, message: 'Job listing not found' });
    }

    if (job.postedBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Only the job poster can update application status'
      });
    }

    const application = job.applications.id(req.params.applicationId);
    if (!application) {
      return res.status(404).json({ success: false, message: 'Application not found' });
    }

    application.status = status;
    await job.save();

    notifyUser({
      recipient: application.applicant,
      sender: req.user._id,
      type: 'job_application',
      entityId: job._id,
      entityModel: 'Job',
      message: `Updated your application status for "${job.title}" to ${status}`
    });

    res.status(200).json({
      success: true,
      message: 'Application status updated',
      applicationId: req.params.applicationId,
      status
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete job
// @route   DELETE /api/jobs/:id
// @access  Private
const deleteJob = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }

    const job = await Job.findById(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, message: 'Job not found' });
    }

    if (job.postedBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to delete this job'
      });
    }

    await Job.findByIdAndDelete(job._id);

    res.status(200).json({
      success: true,
      message: 'Job listing deleted successfully',
      jobId: req.params.id
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getJobs,
  createJob,
  getJobById,
  applyToJob,
  updateApplicationStatus,
  deleteJob
};
