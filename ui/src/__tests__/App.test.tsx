/**
 * App Component Tests
 *
 * Tests the root App component rendering.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from '../App';

// Mock HallOfMind component
vi.mock('../components/HallOfMind', () => ({
  HallOfMind: () => <div data-testid="hall-of-mind">HallOfMind Component</div>,
}));
vi.mock('../components/mobile/MobileReadView', () => ({
  MobileReadView: () => <div data-testid="mobile-read-view">Mobile Read View</div>,
}));

describe('App', () => {
  const originalPath = window.location.pathname;

  const setPath = (path: string) => {
    window.history.replaceState({}, '', path);
  };

  afterEach(() => {
    setPath(originalPath);
  });

  describe('Rendering', () => {
    it('should render without crashing', async () => {
      setPath('/');
      render(<App />);
      await screen.findByTestId(window.location.pathname === '/mobile' ? 'mobile-read-view' : 'hall-of-mind');

      expect(screen.getByTestId('hall-of-mind')).toBeInTheDocument();
    });

    it('should render HallOfMind component', async () => {
      setPath('/');
      render(<App />);
      await screen.findByTestId(window.location.pathname === '/mobile' ? 'mobile-read-view' : 'hall-of-mind');

      expect(screen.getByText('HallOfMind Component')).toBeInTheDocument();
    });

    it('should not render TestSidebar by default', async () => {
      setPath('/');
      render(<App />);
      await screen.findByTestId(window.location.pathname === '/mobile' ? 'mobile-read-view' : 'hall-of-mind');

      expect(screen.queryByTestId('test-sidebar')).not.toBeInTheDocument();
    });
    it('should render mobile read view on /mobile path', async () => {
      setPath('/mobile');
      render(<App />);
      await screen.findByTestId(window.location.pathname === '/mobile' ? 'mobile-read-view' : 'hall-of-mind');

      expect(screen.getByTestId('mobile-read-view')).toBeInTheDocument();
      expect(screen.queryByTestId('hall-of-mind')).not.toBeInTheDocument();
    });
  });

  describe('Component Structure', () => {
    it('should render a single root component', async () => {
      setPath('/');
      const { container } = render(<App />);
      await screen.findByTestId('hall-of-mind');

      expect(container.firstChild).toBe(screen.getByTestId('hall-of-mind'));
    });

    it('should have proper component hierarchy', async () => {
      setPath('/');
      const { container } = render(<App />);
      await screen.findByTestId('hall-of-mind');

      expect(container.children).toHaveLength(1);
    });
  });

  describe('Integration', () => {
    it('should pass props to HallOfMind if needed', async () => {
      setPath('/');
      render(<App />);
      await screen.findByTestId(window.location.pathname === '/mobile' ? 'mobile-read-view' : 'hall-of-mind');

      // HallOfMind should be rendered
      expect(screen.getByTestId('hall-of-mind')).toBeInTheDocument();
    });

    it('should be exportable as default export', async () => {
      expect(App).toBeDefined();
      expect(typeof App).toBe('function');
    });
  });
});
