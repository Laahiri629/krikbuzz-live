// Prints a key pair for wicket notifications. Put them in your environment variables.
import * as webpush from 'web-push';

const keys = await webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}`);
