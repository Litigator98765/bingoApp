let client = null;

function getClient() {
  if (!process.env.SES_FROM) return null;
  if (!client) {
    const { SESv2Client } = require('@aws-sdk/client-sesv2');
    client = new SESv2Client({ region: process.env.AWS_REGION || 'us-east-1' });
  }
  return client;
}

async function sendResetEmail(to, displayName, link) {
  const subject = 'Reset your Bingo 2027 password';
  const text = `Hi ${displayName},\n\nSomeone (hopefully you) asked to reset your Bingo 2027 password. Open this link within 1 hour to choose a new one:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`;

  const ses = getClient();
  if (!ses) {
    if (process.env.NODE_ENV !== 'test') {
      console.log(`[mailer] SES not configured. Reset link for ${to}: ${link}`);
    }
    return;
  }
  const { SendEmailCommand } = require('@aws-sdk/client-sesv2');
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: process.env.SES_FROM,
      Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: subject }, Body: { Text: { Data: text } } } },
    })
  );
}

module.exports = { sendResetEmail };
