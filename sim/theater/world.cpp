#include "world.hpp"
#include <algorithm>
#include <chrono>
#include <stdexcept>

namespace theater {
Json Entity::json() const {
    Json points=Json::array(); for(const auto& p:route) points.push_back(p.json());
    return {{"id",id},{"name",name},{"type",type},{"domain",domain},{"team",team},
        {"position",position.json()},{"heading",heading},{"speed",speed},
        {"cruiseSpeed",cruiseSpeed},{"maxSpeed",maxSpeed},{"fuel",fuel},
        {"status",status},{"holding",holding},{"route",points},{"waypoint",waypoint},{"loop",loop}};
}
World::World() { registerSystem("navigation",navigationSystem); }
void World::event(const std::string& text) {
    events.push_back({{"time",time},{"text",text}});
    if(events.size()>40) events.erase(events.begin());
}
Entity World::makeEntity(const Json& spec) const {
    Entity e;
    e.id=spec.at("id"); e.name=spec.at("name"); e.type=spec.at("type");
    const auto& definition=definitions.at(e.type);
    e.domain=definition.at("domain"); e.team=spec.value("team","blue");
    e.position=Position::from(spec.at("position"));
    e.maxSpeed=definition.at("maxSpeed"); e.cruiseSpeed=std::clamp(spec.value("speed",definition.value("cruiseSpeed",0.)),0.,e.maxSpeed);
    e.acceleration=definition.value("acceleration",1.); e.turnRate=definition.value("turnRate",30.);
    e.climbRate=definition.value("climbRate",5.); e.endurance=definition.value("endurance",36000.);
    e.clearance=definition.value("clearance",5.); e.heading=spec.value("heading",0.);
    e.loop=spec.value("loop",true);
    for(const auto& p:spec.value("route",Json::array())) e.route.push_back(Position::from(p));
    if(e.domain=="ground") e.position.altitude=terrain.sample(e.position.east,e.position.north)+1.5;
    if(e.domain=="surface") e.position.altitude=0;
    if(e.domain=="air") e.position.altitude=std::max(e.position.altitude,terrain.sample(e.position.east,e.position.north)+e.clearance);
    if(e.domain=="subsurface") {
        const double floor=terrain.sample(e.position.east,e.position.north);
        if(floor+e.clearance>-5) throw std::runtime_error("Insufficient water depth for submarine clearance");
        e.position.altitude=std::clamp(e.position.altitude,floor+e.clearance,-5.);
    }
    if(e.route.empty()) { e.holding=true; e.status="holding"; }
    return e;
}
void World::load(const Json& config, bool reuseTerrain) {
    if(config.dump().size()>700000 || config.at("definitions").dump().size()>200000)
        throw std::runtime_error("Content pack exceeds transport budget");
    if(config.at("scenario").at("assets").size()>250) throw std::runtime_error("Maximum 250 assets");
    size_t routePoints=0;
    for(const auto& a:config.at("scenario").at("assets")) {
        const auto count=a.value("route",Json::array()).size();
        if(count>500) throw std::runtime_error("Maximum 500 waypoints per asset");
        routePoints+=count;
    }
    if(routePoints>4000) throw std::runtime_error("Maximum 4000 total waypoints");
    Terrain nextTerrain;
    if(reuseTerrain) nextTerrain=terrain;
    else nextTerrain.load(config.at("terrain"));
    auto previousTerrain=std::move(terrain); auto previousDefinitions=definitions;
    terrain=std::move(nextTerrain); definitions=config.at("definitions");
    std::vector<Entity> next;
    try { for(const auto& spec:config.at("scenario").at("assets")) next.push_back(makeEntity(spec)); }
    catch(...) { terrain=std::move(previousTerrain); definitions=previousDefinitions; throw; }
    initial=config; scenario=config.at("scenario"); entities=std::move(next);
    time=0; tick=0; sequence=0; running=false; ++generation;
    events=Json::array(); event("Scenario loaded: "+scenario.at("name").get<std::string>());
}
void World::command(const Json& c) {
    const auto action=c.at("action").get<std::string>();
    if(action=="load") { load(c); return; }
    if(initial.is_null()) throw std::runtime_error("Load a scenario first");
    if(action=="play") { running=true; event("Simulation running"); }
    else if(action=="pause") { running=false; event("Simulation paused"); }
    else if(action=="reset") { const auto saved=initial; load(saved,true); }
    else if(action=="rate") {
        const int next=c.at("value");
        if(next!=1 && next!=4 && next!=16) throw std::runtime_error("Rate must be 1, 4 or 16");
        rate=next;
    } else if(action=="step") {
        if(running) throw std::runtime_error("Pause before stepping");
        for(int i=0;i<50;++i) step();
    } else if(action=="spawn") {
        if(entities.size()>=250) throw std::runtime_error("Maximum 250 assets");
        auto entity=makeEntity(c.at("asset"));
        size_t count=entity.route.size();for(const auto& e:entities) count+=e.route.size();
        if(entity.route.size()>500 || count>4000) throw std::runtime_error("Waypoint budget exceeded");
        if(std::any_of(entities.begin(),entities.end(),[&](const auto& e){return e.id==entity.id;}))
            throw std::runtime_error("Duplicate asset ID");
        event("Asset added: "+entity.name); entities.push_back(std::move(entity));
    } else if(action=="remove" || action=="hold" || action=="resume" || action=="speed" || action=="route") {
        const std::string id=c.at("id");
        auto found=std::find_if(entities.begin(),entities.end(),[&](const auto& e){return e.id==id;});
        if(found==entities.end()) throw std::runtime_error("Unknown asset");
        if(action=="remove") { event("Asset removed: "+found->name); entities.erase(found); }
        else if(action=="route") {
            std::vector<Position> route;
            for(const auto& point:c.at("points")) route.push_back(Position::from(point));
            size_t count=route.size();for(const auto& e:entities) if(e.id!=id) count+=e.route.size();
            if(route.size()>500 || count>4000) throw std::runtime_error("Waypoint budget exceeded");
            found->route=std::move(route);found->waypoint=0;found->holding=found->route.empty();
            found->status=found->holding?"holding":"patrolling";
            event("Route updated: "+found->name);
        }
        else if(action=="speed") found->cruiseSpeed=std::clamp(c.at("value").get<double>(),0.,found->maxSpeed);
        else { found->holding=action=="hold"; found->status=found->holding?"holding":"patrolling"; event(found->name+(found->holding?" holding position":" resuming route")); }
    } else throw std::runtime_error("Unknown action");
}
void World::step() {
    for(auto& [_,system]:systems) system(*this,.02);
    ++tick; time=tick*.02;
}
Json World::snapshot() {
    Json assets=Json::array(); for(const auto& e:entities) assets.push_back(e.json());
    const double now=std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count();
    auto terrainMetadata=initial.is_null()?Json::object():initial.at("terrain");terrainMetadata.erase("file");
    return {{"type","world"},{"generation",generation},{"seq",sequence++},{"tick",tick},
        {"time",time},{"running",running},{"rate",rate},{"scenario",scenario},
        {"assets",assets},{"events",events},{"sensor_time",now},
        {"definitions",definitions},{"terrain",terrainMetadata}};
}
}
