// The admin page is only reachable by typing its address; nothing links to it.
const isAdminPage = location.pathname.replace(/\/+$/, "").endsWith("/admin");

if (isAdminPage) {
  void import("./admin").then((m) => m.mountAdmin());
} else {
  void import("./main");
}
