type TypeDefinition = {
  category: string;
  label: string;
  defaults: { inApp: boolean; email: boolean };
  mandatory: boolean;
};

export const NOTIFICATION_TYPES = {
  'enrollment.assigned': {
    category: 'Courses',
    label: 'Someone enrolls you in a course',
    defaults: { inApp: true, email: true },
    mandatory: false,
  },
  'course.new_enrollment': {
    category: 'Courses',
    label: 'A learner enrolls in a course you created',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'course.completed': {
    category: 'Progress',
    label: 'You complete a course',
    defaults: { inApp: true, email: true },
    mandatory: false,
  },
  'account.password_changed': {
    category: 'Security',
    label: 'Your password is changed',
    defaults: { inApp: true, email: true },
    mandatory: true,
  },
  'account.email_changed': {
    category: 'Security',
    label: 'Your email address is changed',
    defaults: { inApp: true, email: true },
    mandatory: true,
  },
  'goal.course_due': {
    category: 'Goals',
    label: 'A course goal is almost due',
    defaults: { inApp: true, email: true },
    mandatory: false,
  },
  'announcement.new': {
    category: 'Announcements',
    label: 'New announcements',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'announcement.urgent': {
    category: 'Announcements',
    label: 'Urgent announcements',
    defaults: { inApp: true, email: true },
    mandatory: false,
  },
  'discussion.reply': {
    category: 'Discussions',
    label: 'Someone replies to your post',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'discussion.mention': {
    category: 'Discussions',
    label: 'Someone mentions you',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'discussion.new_thread': {
    category: 'Discussions',
    label: 'A discussion starts in a course you teach',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'discussion.report': {
    category: 'Discussions',
    label: 'A post is reported in a course you moderate',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'message.new': {
    category: 'Messages',
    label: 'You receive a direct message',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'message.report': {
    category: 'Messages',
    label: 'A direct message is reported (administrators)',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'certificate.issued': {
    category: 'Certificates',
    label: 'You receive a certificate',
    defaults: { inApp: true, email: true },
    mandatory: false,
  },
  'certificate.revoked': {
    category: 'Certificates',
    label: 'One of your certificates is revoked',
    defaults: { inApp: true, email: true },
    mandatory: true,
  },
  'export.ready': {
    category: 'Reports',
    label: 'A report you requested is ready',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },

  'badge.earned': {
    category: 'Achievements',
    label: 'You earn a badge',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },

  'live.starting': {
    category: 'Live classes',
    label: 'A live class is about to start',
    defaults: { inApp: true, email: false },
    mandatory: false,
  },
  'live.cancelled': {
    category: 'Live classes',
    label: 'A live class is cancelled',
    defaults: { inApp: true, email: true },
    mandatory: false,
  },

  'account.2fa_enabled': {
    category: 'Security',
    label: 'Two-factor authentication is turned on',
    defaults: { inApp: true, email: true },
    mandatory: true,
  },
  'account.2fa_disabled': {
    category: 'Security',
    label: 'Two-factor authentication is turned off',
    defaults: { inApp: true, email: true },
    mandatory: true,
  },
  'account.locked': {
    category: 'Security',
    label: 'Your account is temporarily locked',
    defaults: { inApp: true, email: true },
    mandatory: true,
  },
} as const satisfies Record<string, TypeDefinition>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export const NOTIFICATION_TYPE_LIST = Object.keys(NOTIFICATION_TYPES) as [
  NotificationType,
  ...NotificationType[],
];

export const definitionOf = (type: NotificationType): TypeDefinition => NOTIFICATION_TYPES[type];
