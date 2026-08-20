import { Routes, Route } from 'react-router-dom';
import BrowsePage from './pages/BrowsePage';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<BrowsePage />} />
    </Routes>
  );
}
