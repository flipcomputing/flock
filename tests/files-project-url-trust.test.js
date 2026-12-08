import { expect } from 'chai';
import { isPromptedProjectUrl, isTrustedProjectUrl } from '../config.js';

export function runFilesProjectUrlTrustTests() {
  describe('main/files project URL trust list', function () {
    it('trusts the current origin', function () {
      const url = new URL('examples/starter.flock', window.location.href);
      expect(isTrustedProjectUrl(url)).to.equal(true);
    });

    it('checks same-origin against a given editor origin', function () {
      const page = new URL('https://example.com/games/demo.html');
      expect(isTrustedProjectUrl(page, 'https://example.com')).to.equal(true);
      expect(isTrustedProjectUrl(page, 'https://flipcomputing.github.io')).to.equal(false);
    });

    it('does not trust github.com pages, which browsers cannot fetch', function () {
      expect(
        isTrustedProjectUrl(
          new URL('https://github.com/flipcomputing/flockxr-projects/blob/main/demo.flock')
        )
      ).to.equal(false);
    });

    it('does not trust flockxr.com or its subdomains', function () {
      expect(isTrustedProjectUrl(new URL('https://flockxr.com/demo.flock'))).to.equal(false);
      expect(isTrustedProjectUrl(new URL('https://app.flockxr.com/demo.flock'))).to.equal(false);
      expect(isTrustedProjectUrl(new URL('https://games.flockxr.com/x/demo.html'))).to.equal(false);
    });

    it('trusts raw files from the flockxr-projects repo', function () {
      expect(
        isTrustedProjectUrl(
          new URL(
            'https://raw.githubusercontent.com/flipcomputing/flockxr-projects/refs/heads/main/Fidget%20spinner.flock'
          )
        )
      ).to.equal(true);
    });

    it('rejects a sibling repo that only shares the name prefix', function () {
      expect(
        isTrustedProjectUrl(
          new URL('https://github.com/flipcomputing/flockxr-projects-evil/demo.flock')
        )
      ).to.equal(false);
      expect(
        isTrustedProjectUrl(
          new URL('https://raw.githubusercontent.com/flipcomputing/flockxr-projects-evil/x.flock')
        )
      ).to.equal(false);
    });

    it('rejects raw files from other repos', function () {
      expect(
        isTrustedProjectUrl(new URL('https://raw.githubusercontent.com/someone/projects/x.flock'))
      ).to.equal(false);
    });

    it('rejects an untrusted third-party host', function () {
      expect(isTrustedProjectUrl(new URL('https://example.com/demo.flock'))).to.equal(false);
    });
  });

  describe('main/files project URL trust list, asking first', function () {
    it('asks about raw files from any GitHub repo', function () {
      expect(
        isPromptedProjectUrl(new URL('https://raw.githubusercontent.com/someone/projects/x.flock'))
      ).to.equal(true);
    });

    it('does not ask about other hosts', function () {
      expect(isPromptedProjectUrl(new URL('https://example.com/demo.flock'))).to.equal(false);
      expect(isPromptedProjectUrl(new URL('https://github.com/someone/projects/x.flock'))).to.equal(
        false
      );
      expect(
        isPromptedProjectUrl(new URL('https://raw.githubusercontent.com.evil.com/x.flock'))
      ).to.equal(false);
    });

    it('does not ask about raw GitHub over http or on another port', function () {
      expect(
        isPromptedProjectUrl(new URL('http://raw.githubusercontent.com/someone/projects/x.flock'))
      ).to.equal(false);
      expect(
        isPromptedProjectUrl(
          new URL('https://raw.githubusercontent.com:8443/someone/projects/x.flock')
        )
      ).to.equal(false);
    });
  });
}
