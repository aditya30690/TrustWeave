import Navbar from './components/Navbar';
import Hero from './components/Hero';
import WhyTrustWeave from './components/WhyTrustWeave';
import HowTrustWeaveWorks from './components/HowTrustWeaveWorks';
import TrustEngine from './components/TrustEngine';
import CloudTrustInfrastructure from './components/CloudTrustInfrastructure';
import DigitalProvenance from './components/DigitalProvenance';
import ScrollStory from './components/ScrollStory';
import AboutTrustWeave from './components/AboutTrustWeave';
import LandingFooter from './components/LandingFooter';

function App() {
  return (
    <div id="app">
      <Navbar />

      <main>
        <Hero />
        <WhyTrustWeave />
        <HowTrustWeaveWorks />
        <TrustEngine />
        <CloudTrustInfrastructure />
        <DigitalProvenance />
        <ScrollStory />
        <AboutTrustWeave />
      </main>
      <LandingFooter />
    </div>
  );
}

export default App;