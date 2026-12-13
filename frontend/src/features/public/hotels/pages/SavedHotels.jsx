import { getGuestAccessToken } from '../../../../core/utils/authSession';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Heart, MapPin, Star, ArrowLeft, Loader } from 'lucide-react';
import { Building2 } from 'lucide-react';
import { getWishlistHotels, toggleWishlist as toggleWishlistApi } from '../../../../core/api/services/user.service';
import SmartImage from '../../../../shared/components/SmartImage';

// "Lakeside, Pokhara" — skips the city when the address already ends with it.
const formatAddress = (location = {}) => {
  const address = (location.address || '').trim();
  const city = (location.city || '').trim();
  if (!address) return city || 'Nepal';
  if (!city || address.toLowerCase().includes(city.toLowerCase())) return address;
  return `${address}, ${city}`;
};
import { toast } from 'react-toastify';
import { usePageMeta } from '../lib/pageMeta';

const SavedHotels = () => {
  usePageMeta({ title: "Saved hotels", description: "Hotels you saved on StayHaven." });
  const navigate = useNavigate();
  const [savedHotels, setSavedHotels] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isEmpty, setIsEmpty] = useState(false);
  // Saved hotels that have since been taken down or suspended.
  const [unavailableCount, setUnavailableCount] = useState(0);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const loadSavedHotels = async () => {
      setIsLoading(true);
      try {
        const token = getGuestAccessToken();
        if (!token) {
          navigate('/guest/login', { state: { from: '/saved-hotels', message: 'Sign in to see your saved hotels' } });
          return;
        }

        const { hotels = [], unavailable = 0 } = await getWishlistHotels();
        setSavedHotels(hotels);
        setIsEmpty(hotels.length === 0);
        setUnavailableCount(unavailable);
      } catch (err) {
        console.error('Error loading saved hotels:', err);
        toast.error('Failed to load saved hotels');
        setIsEmpty(true);
      } finally {
        setIsLoading(false);
      }
    };

    loadSavedHotels();
  }, [navigate]);

  const toggleWishlist = async (hotelId, e) => {
    e.stopPropagation();
    try {
      const { message } = await toggleWishlistApi(hotelId);
      setSavedHotels((current) => {
        const next = current.filter((hotel) => String(hotel._id) !== String(hotelId));
        setIsEmpty(next.length === 0);
        return next;
      });
      window.dispatchEvent(new Event('wishlistUpdated'));
      toast.success(message || '❤️ Removed from saved');
    } catch {
      toast.error('Failed to update saved hotels');
    }
  };

  const handleBackClick = () => {
    navigate('/hotels');
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 flex items-center justify-center pt-24">
        <div className="flex flex-col items-center gap-4">
          <Loader className="w-12 h-12 text-teal-600 animate-spin" />
          <p className="text-gray-600 font-medium">Loading your saved hotels...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100">
      <div className="pt-28 pb-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          {/* Header */}
          <div className="mb-12">
            <button
              onClick={handleBackClick}
              className="inline-flex items-center gap-2 text-teal-600 hover:text-teal-700 font-semibold mb-6 transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
              Back to Hotels
            </button>
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center">
                <Heart className="w-6 h-6 text-red-500 fill-red-500" />
              </div>
              <div>
                <h1 className="text-4xl font-bold text-gray-900">Saved Hotels</h1>
                <p className="text-gray-600 mt-1">Your collection of favorite stays</p>
              </div>
            </div>
          </div>

          {unavailableCount > 0 && (
            <p role="status" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {unavailableCount === 1 ? 'One hotel you saved is' : `${unavailableCount} hotels you saved are`} no longer taking bookings, so {unavailableCount === 1 ? "it isn't" : "they aren't"} shown.
            </p>
          )}

          {/* Empty State */}
          {isEmpty ? (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-200 py-24 px-8 text-center">
              <div className="w-20 h-20 rounded-full bg-gray-100 flex items-center justify-center mx-auto mb-6">
                <Heart className="w-10 h-10 text-gray-300" />
              </div>
              <h2 className="text-2xl font-bold text-gray-900 mb-2">No saved hotels yet</h2>
              <p className="text-gray-600 mb-8 max-w-md mx-auto">
                Start exploring and save your favorite hotels to view them anytime. Click the heart icon on any hotel to add it to your collection.
              </p>
              <button
                onClick={() => navigate('/hotels')}
                className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-teal-500 to-teal-600 text-white font-semibold rounded-xl hover:from-teal-600 hover:to-teal-700 transition-all shadow-lg hover:shadow-xl"
              >
                Explore Hotels
              </button>
            </div>
          ) : (
            <div>
              {/* Count Badge */}
              <div className="mb-8 inline-block">
                <span className="px-4 py-2 bg-red-100 text-red-700 font-semibold rounded-full text-sm">
                  {savedHotels.length} hotel{savedHotels.length !== 1 ? 's' : ''} saved
                </span>
              </div>

              {/* Hotels Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                {savedHotels.map((hotel) => (
                  <div
                    key={hotel._id}
                    onClick={() => navigate(`/hotels/${hotel._id}`)}
                    className="group bg-white rounded-2xl overflow-hidden shadow-sm border border-gray-200 hover:shadow-xl transition-all duration-300 cursor-pointer"
                  >
                    {/* Image Container */}
                    <div className="relative h-56 overflow-hidden bg-gray-200">
                      <SmartImage
                        src={hotel.images?.[0]}
                        alt={hotel.name}
                        icon={Building2}
                        className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-300"
                      />

                      {/* Wishlist Button */}
                      <button
                        onClick={(e) => toggleWishlist(hotel._id, e)}
                        className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white shadow-lg flex items-center justify-center hover:scale-110 transition-transform duration-200"
                        aria-label="Remove from wishlist"
                      >
                        <Heart className="w-5 h-5 text-red-500 fill-red-500" />
                      </button>

                      {/* Category Badge */}
                      {hotel.category && (
                        <div className="absolute top-4 left-4">
                          <span className="px-3 py-1 bg-teal-500 text-white text-xs font-bold rounded-full">
                            {hotel.category}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Content */}
                    <div className="p-6">
                      {/* Rating */}
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-1">
                          {[...Array(5)].map((_, i) => (
                            <Star
                              key={i}
                              className={`w-4 h-4 ${
                                i < Math.round(Number(hotel.rating) || 0)
                                  ? 'text-amber-400 fill-amber-400'
                                  : 'text-gray-300'
                              }`}
                            />
                          ))}
                        </div>
                        <span className="text-sm font-semibold text-gray-900">
                          {Number(hotel.rating) > 0 ? Number(hotel.rating).toFixed(1) : 'New'}
                        </span>
                      </div>

                      {/* Hotel Name */}
                      <h3 className="text-lg font-bold text-gray-900 mb-2 line-clamp-2">
                        {hotel.name}
                      </h3>

                      {/* Location */}
                      <div className="flex items-start gap-2 mb-4">
                        <MapPin className="w-4 h-4 text-teal-600 flex-shrink-0 mt-0.5" />
                        <span className="text-sm text-gray-600">
                          {formatAddress(hotel.location)}
                        </span>
                      </div>

                      {/* Review Count */}
                      {hotel.reviewCount > 0 && (
                        <p className="text-xs text-gray-500 mb-4">
                          {hotel.reviewCount} review{hotel.reviewCount === 1 ? '' : 's'}
                        </p>
                      )}

                      {/* Price */}
                      <div className="pt-4 border-t border-gray-200">
                        <div className="flex items-baseline justify-between">
                          <span className="text-2xl font-bold text-teal-600">
                            {hotel.priceRange?.min > 0 ? `NPR ${hotel.priceRange.min.toLocaleString()}` : 'See rooms'}
                          </span>
                          <span className="text-sm text-gray-600">/night</span>
                        </div>
                      </div>

                      {/* View Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/hotels/${hotel._id}`);
                        }}
                        className="w-full mt-4 py-3 bg-teal-50 text-teal-600 font-semibold rounded-xl hover:bg-teal-100 transition-colors"
                      >
                        View Details
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SavedHotels;
