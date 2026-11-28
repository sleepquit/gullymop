# Security

gullymop is a server people expose to the internet, so security reports are
very welcome.

## Reporting a problem

Please **don't open a public issue** for a security problem. Use GitHub's
private reporting instead: the repository's **Security** tab, then **Report a
vulnerability**. Say what is affected, how to reproduce it, and what someone
could do with it. You will get an answer, and credit if you want it, once a
fix is out.

## Supported versions

Only the latest commit on `main` is supported; fixes land there. If you run
your own server, update it with the steps in [docs/DEPLOY.md](docs/DEPLOY.md).

## What the server already does

So you know where to look:

- Room access uses signed, expiring join tickets; spectators cannot change the map.
- Uploaded textures are checked (type, size, image dimensions) and stripped of metadata.
- Chat, room creation, joins, sign-ins and public map requests are rate limited.
- Admin sessions are cookie-based, require a custom header against CSRF, and
  passwords are stored as scrypt hashes.
- Visitor addresses are never stored; reports and activity counts use keyed hashes.
