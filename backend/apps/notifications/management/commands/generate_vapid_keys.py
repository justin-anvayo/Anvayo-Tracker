from django.core.management.base import BaseCommand

from apps.notifications.push import generate_keys


class Command(BaseCommand):
    help = "Print a new VAPID key pair for browser push. Set them once in the environment and never rotate casually."

    def handle(self, *args, **opts):
        keys = generate_keys()
        self.stdout.write(f"VAPID_PUBLIC_KEY={keys['public_key']}\nVAPID_PRIVATE_KEY={keys['private_key']}")
        self.stderr.write("Changing these later invalidates every browser's push subscription.")
