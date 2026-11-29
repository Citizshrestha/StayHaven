import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getAdminHotels } from '../../../../core/api/services/hotel.service';
import { getAdminUsers } from '../../../../core/api/services/user.service';
import './HeaderSearch.css';

const PER_GROUP = 5;
const MIN_CHARS = 2;

const HOTEL_STATUS = { approved: 'Approved', pending: 'Pending', rejected: 'Rejected', suspended: 'Suspended' };
const ROLE_LABELS = {
  guest: 'Guest', owner: 'Owner', hoteladmin: 'Hotel admin', superadmin: 'Super admin', manager: 'Manager',
  receptionist: 'Reception', waiter: 'Waiter', chief: 'Kitchen', kitchen: 'Kitchen', housekeeping: 'Housekeeping', maintenance: 'Maintenance',
};

const hotelPlace = (h) => [h.location?.city, h.location?.country].filter(Boolean).join(', ') || h.location?.address || '';
const userRole = (u) => {
  const r = u.role?.name || u.companyRole || 'guest';
  return ROLE_LABELS[r] || r;
};
const hotelLogo = (h) => {
  const l = h.logo?.url || h.logo;
  return typeof l === 'string' && l ? l : null;
};
const initials = (text = '') => text.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || '?';

/**
 * Header search for the super admin: as you type, matching hotels and users
 * appear in a list under the box. Picking one opens the hotel or user list filtered to
 * it; "See all" opens the full matching list.
 */
const HeaderSearch = () => {
  const navigate = useNavigate();
  const listId = useId();
  const boxRef = useRef(null);
  const inputRef = useRef(null);
  const requestRef = useRef(0);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [results, setResults] = useState({ hotels: [], users: [], hotelTotal: 0, userTotal: 0 });
  const [active, setActive] = useState(-1);

  const q = query.trim();

  useEffect(() => {
    if (q.length < MIN_CHARS) {
      setResults({ hotels: [], users: [], hotelTotal: 0, userTotal: 0 });
      setLoading(false);
      setFailed(false);
      return undefined;
    }
    const id = ++requestRef.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      const [hotelRes, userRes] = await Promise.allSettled([
        getAdminHotels({ search: q, limit: PER_GROUP, page: 1, sort: '-createdAt' }),
        getAdminUsers({ search: q, limit: PER_GROUP, page: 1, sort: '-createdAt' }),
      ]);
      if (id !== requestRef.current) return; // a newer search is on its way
      const h = hotelRes.status === 'fulfilled' ? hotelRes.value : null;
      const u = userRes.status === 'fulfilled' ? userRes.value : null;
      const hotels = h?.data || h?.hotels || [];
      const users = u?.users || [];
      setResults({
        hotels,
        users,
        hotelTotal: h?.pagination?.total ?? h?.total ?? hotels.length,
        userTotal: u?.total ?? users.length,
      });
      setFailed(!h && !u);
      setActive(-1);
      setLoading(false);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  // One flat list for arrow-key moves, in the order shown.
  const options = useMemo(() => {
    const list = [];
    results.hotels.forEach((h) => list.push({ kind: 'hotel', key: `h-${h._id}`, item: h }));
    if (results.hotelTotal > results.hotels.length) list.push({ kind: 'all-hotels', key: 'all-hotels' });
    results.users.forEach((u) => list.push({ kind: 'user', key: `u-${u._id}`, item: u }));
    if (results.userTotal > results.users.length) list.push({ kind: 'all-users', key: 'all-users' });
    return list;
  }, [results]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const go = (path, term) => {
    navigate(`${path}?search=${encodeURIComponent(term)}`);
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  const choose = (opt) => {
    if (!opt) return;
    if (opt.kind === 'hotel') go('/hotelmanagement', opt.item.name);
    else if (opt.kind === 'user') go('/usermanagement', opt.item.email || opt.item.username || opt.item.fullname);
    else if (opt.kind === 'all-hotels') go('/hotelmanagement', q);
    else if (opt.kind === 'all-users') go('/usermanagement', q);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (options.length ? (i + 1) % options.length : -1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (options.length ? (i <= 0 ? options.length - 1 : i - 1) : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0) return choose(options[active]);
      if (q.length < MIN_CHARS) return undefined;
      // No row picked: open whichever list has matches (hotels first).
      if (results.hotels.length || !results.users.length) return go('/hotelmanagement', q);
      return go('/usermanagement', q);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActive(-1);
    }
    return undefined;
  };

  const showPanel = open && q.length >= MIN_CHARS;
  const nothing = !loading && !failed && !results.hotels.length && !results.users.length;
  const indexOf = (key) => options.findIndex((o) => o.key === key);
  const optionProps = (key) => {
    const i = indexOf(key);
    return {
      id: `${listId}-${i}`,
      role: 'option',
      'aria-selected': i === active,
      className: `sa-hs-option${i === active ? ' is-active' : ''}`,
      onMouseEnter: () => setActive(i),
      onMouseDown: (e) => e.preventDefault(), // keep focus in the input
      onClick: () => choose(options[i]),
    };
  };

  return (
    <div className="sa-search-container sa-hs" ref={boxRef}>
      <span className="sa-search-icon material-symbols-outlined" aria-hidden="true">search</span>
      <input
        ref={inputRef}
        className="sa-search-input"
        placeholder="Search hotels or users..."
        type="search"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-label="Search hotels or users"
      />

      {showPanel && (
        <div className="sa-hs-panel" id={listId} role="listbox" aria-label="Search results">
          {loading && !options.length && <div className="sa-hs-note">Searching…</div>}
          {failed && <div className="sa-hs-note">Search isn't working right now. Press Enter to search the hotel list.</div>}
          {nothing && <div className="sa-hs-note">No hotels or users match “{q}”.</div>}

          {results.hotels.length > 0 && (
            <div className="sa-hs-group" role="group" aria-label="Hotels">
              <div className="sa-hs-heading">
                <span>Hotels</span>
                <span className="sa-hs-count">{results.hotelTotal}</span>
              </div>
              {results.hotels.map((h) => (
                <div key={h._id} {...optionProps(`h-${h._id}`)}>
                  {hotelLogo(h) ? (
                    <img className="sa-hs-thumb" src={hotelLogo(h)} alt="" />
                  ) : (
                    <span className="sa-hs-thumb sa-hs-thumb--hotel material-symbols-outlined" aria-hidden="true">apartment</span>
                  )}
                  <span className="sa-hs-text">
                    <span className="sa-hs-title">{h.name}</span>
                    <span className="sa-hs-sub">{hotelPlace(h) || 'Location not set'}</span>
                  </span>
                  {h.status && <span className={`sa-hs-tag sa-hs-tag--${h.status}`}>{HOTEL_STATUS[h.status] || h.status}</span>}
                </div>
              ))}
              {results.hotelTotal > results.hotels.length && (
                <div {...optionProps('all-hotels')}>
                  <span className="sa-hs-more">See all {results.hotelTotal} hotels</span>
                </div>
              )}
            </div>
          )}

          {results.users.length > 0 && (
            <div className="sa-hs-group" role="group" aria-label="Users">
              <div className="sa-hs-heading">
                <span>Users</span>
                <span className="sa-hs-count">{results.userTotal}</span>
              </div>
              {results.users.map((u) => {
                const name = u.fullname || u.username || u.email;
                const avatar = u.avatar?.url || u.avatar || u.profileImage;
                return (
                  <div key={u._id} {...optionProps(`u-${u._id}`)}>
                    {typeof avatar === 'string' && avatar ? (
                      <img className="sa-hs-thumb sa-hs-thumb--round" src={avatar} alt="" />
                    ) : (
                      <span className="sa-hs-thumb sa-hs-thumb--round sa-hs-thumb--user" aria-hidden="true">{initials(name)}</span>
                    )}
                    <span className="sa-hs-text">
                      <span className="sa-hs-title">{name}</span>
                      <span className="sa-hs-sub">{u.email}</span>
                    </span>
                    <span className="sa-hs-tag">{userRole(u)}</span>
                  </div>
                );
              })}
              {results.userTotal > results.users.length && (
                <div {...optionProps('all-users')}>
                  <span className="sa-hs-more">See all {results.userTotal} users</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default HeaderSearch;
