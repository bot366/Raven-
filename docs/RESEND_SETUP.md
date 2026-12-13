# Resend setup — not required for account registration

Raven's account registration flow has changed. Users now authenticate with Google OpenID Connect, and Google supplies the verified email claim. Resend is no longer required for registration, email verification, password reset or administrator bootstrap.

Do not configure Resend to enable Google sign-in.

A transactional email provider may still be selected later for transfer invitations, expiry reminders and other notifications. That is a separate product feature and will be designed in the notifications stage.
