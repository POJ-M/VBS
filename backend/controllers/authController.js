const User = require('../models/User');
const sessions = require('../services/sessionService');
const bcrypt = require('bcryptjs');
const dummyHash = bcrypt.hashSync(require('node:crypto').randomUUID(), 12);

// @desc    Login user
// @route   POST /api/auth/login
// @access  Public
const login = async (req, res, next) => {
  try {
    const { userID, password } = req.body;
    if (typeof userID !== 'string' || !userID.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, message: 'Please provide username and password' });
    }

    const user = await User.findOne({ userID: userID.toLowerCase().trim() }).select('+password');

    // Perform the same bcrypt work even when the account is missing.
    const isValid = await bcrypt.compare(password, user?.password || dummyHash);

    if (!user || !isValid) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
    if (!user.isActive) {
      return res.status(401).json({ success: false, message: 'Account is deactivated. Contact admin.' });
    }

    const tokens = await sessions.startSession(user);
    if (!tokens) return res.status(401).json({ success: false, message: 'Sign in again' });
    req.auditActor = user._id;
    return sessions.sendSession(req, res, tokens, user);
  } catch (err) { next(err); }
};

const refresh = async (req, res, next) => {
  try {
    const token = sessions.readToken(req);
    const tokens = token && await sessions.rotateSession(token);
    if (!tokens) return res.status(401).json({ success: false, message: 'Session expired' });
    return sessions.sendSession(req, res, tokens);
  } catch (err) { next(err); }
};

const logout = async (req, res, next) => {
  try {
    const token = sessions.readToken(req);
    if (req.sessionId || token) {
      await User.updateOne({ _id: req.user._id }, {
        $pull: { refreshTokens: req.sessionId ? { sid: req.sessionId } : { token } },
      });
    }
    sessions.clearCookie(res);
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (err) { next(err); }
};

// @desc    Change password
// @route   PUT /api/auth/change-password
// @access  Private
const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || !currentPassword || typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ success: false, message: 'Provide current and new password' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, message: 'New password must be at least 8 characters' });
    }
    // FIX: Enforce stronger passwords in production
    if (process.env.NODE_ENV === 'production') {
      const strongPassword = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;
      if (!strongPassword.test(newPassword)) {
        return res.status(400).json({
          success: false,
          message: 'Password must contain uppercase, lowercase, and a number',
        });
      }
    }

    const user = await User.findById(req.user._id).select('+password +refreshTokens');
    if (!(await user.comparePassword(currentPassword))) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect' });
    }
    if (await user.comparePassword(newPassword)) {
      return res.status(400).json({ success: false, message: 'New password must differ from current password' });
    }

    user.password = newPassword;
    user.mustChangePassword = false;
    user.sessionVersion += 1;
    user.refreshTokens = []; // Invalidate all sessions on password change
    await user.save();

    sessions.clearCookie(res);
    res.json({ success: true, message: 'Password changed successfully. Please login again.' });
  } catch (err) {
    next(err);
  }
};

// @desc    Get current user profile
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res) => {
  // req.user already excludes password and refreshTokens (set in protect middleware)
  res.json({ success: true, data: req.user });
};

module.exports = { login, refresh, logout, changePassword, getMe };
