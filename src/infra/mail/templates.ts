import type { Mail } from './mailer.js';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

type Content = {
  to: string;
  subject: string;
  name: string;
  intro: string;
  action: string;
  link: string;
  outro: string;
};

function build(c: Content): Mail {
  return {
    to: c.to,
    subject: c.subject,
    text: `Hi ${c.name},\n\n${c.intro}\n\n${c.action}: ${c.link}\n\n${c.outro}\n`,
    html:
      `<p>Hi ${escapeHtml(c.name)},</p><p>${escapeHtml(c.intro)}</p>` +
      `<p><a href="${escapeHtml(c.link)}">${escapeHtml(c.action)}</a></p>` +
      `<p>${escapeHtml(c.outro)}</p>`,
  };
}

type Input = { to: string; name: string; link: string };

export const verifyEmailMail = (i: Input) =>
  build({
    ...i,
    subject: 'Confirm your email address',
    intro: 'Welcome! Please confirm your email address to finish setting up your account.',
    action: 'Confirm email',
    outro: 'This link expires in 24 hours. If you did not create an account, ignore this email.',
  });

export const passwordResetMail = (i: Input) =>
  build({
    ...i,
    subject: 'Reset your password',
    intro: 'We received a request to reset your password.',
    action: 'Reset password',
    outro: 'This link expires in 1 hour. If you did not ask for this, you can safely ignore it.',
  });

export const changeEmailMail = (i: Input) =>
  build({
    ...i,
    subject: 'Confirm your new email address',
    intro: 'You asked to use this address for your account. Confirm it to finish the change.',
    action: 'Confirm new email',
    outro:
      'This link expires in 1 hour. If you did not ask for this, ignore this email and nothing will change.',
  });

export const notificationMail = (i: {
  to: string;
  name: string;
  title: string;
  body: string;
  link?: string;
}): Mail => ({
  to: i.to,
  subject: i.title.replace(/[\r\n]+/g, ' '),
  text:
    `Hi ${i.name},\n\n${i.body}\n` +
    (i.link ? `\nOpen: ${i.link}\n` : '') +
    '\nYou can choose which notifications you receive in your account settings.\n',
  html:
    `<p>Hi ${escapeHtml(i.name)},</p><p>${escapeHtml(i.body)}</p>` +
    (i.link ? `<p><a href="${escapeHtml(i.link)}">Open</a></p>` : '') +
    '<p style="color:#666">You can choose which notifications you receive in your account settings.</p>',
});
