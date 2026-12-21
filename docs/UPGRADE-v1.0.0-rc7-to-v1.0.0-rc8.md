# Upgrade StackPanel rc7 -> rc8
Preserves state/secrets/password/sites/stacks (including public-port Docker stacks).
```bash
sudo tar -czf /root/stackpanel-rc7-backup-$(date +%F-%H%M).tgz /var/lib/stackpanel /etc/stackpanel /opt/stackpanel
cd /root && unzip stackpanel-v1.0.0-rc8-vps-test.zip && cd stackpanel-v1.0.0-rc8
sudo bash install.sh --dry-run
sudo bash install.sh --with-docker --with-node --with-redis --with-rclone --with-webmail --with-php84
bash scripts/acceptance-test.sh --create-test-records
```
BIND9 is installed/enabled by default in rc8 (--without-dns opts out). Docker apps get public /apps/<stack>/ access; existing public binds are preserved.
