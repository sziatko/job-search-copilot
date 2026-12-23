import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LinkRow, rowLinkClass } from './LinkRow';

describe('LinkRow', () => {
  it('is one list item with one link named by its title', () => {
    render(
      <ul>
        <LinkRow>
          <div>
            <a href="/vacancies/1" className={rowLinkClass}>
              Backend Engineer
            </a>
            <div>Acme #1</div>
          </div>
        </LinkRow>
      </ul>,
    );

    const item = screen.getByRole('listitem');
    const links = within(item).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Backend Engineer');
    expect(item.querySelector('[aria-hidden="true"]')).toHaveTextContent('›');
  });
});
