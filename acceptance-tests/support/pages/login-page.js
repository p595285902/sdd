'use strict';

// Page object for the login screen. Every UI identifier for this screen lives
// here; steps call the intent methods only.

class LoginPage {
  constructor(world) {
    this.world = world;
  }

  get page() {
    return this.world.page;
  }

  async open() {
    await this.page.goto('/login');
  }

  async submit(email, password) {
    await this.open();
    await this.page.getByTestId('email-input').fill(email);
    await this.page.getByTestId('password-input').fill(password);
    await this.page.getByRole('button', { name: 'Log In' }).click();
  }

  async signOut() {
    await this.page.getByTestId('user-menu').click();
    await this.page.getByRole('menuitem', { name: 'Log Out', exact: true }).click();
    await this.page.waitForURL(this.world.baseUrl + '/login');
  }

  heading() {
    return this.page.getByRole('heading', { name: 'Login to your account' });
  }
}

module.exports = { LoginPage };
